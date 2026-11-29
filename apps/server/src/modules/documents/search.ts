import { and, asc, desc, eq, inArray, isNotNull, isNull, not, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  can,
  checkSearchQuery,
  cleanExcerpt,
  foldTr,
  parseSearchQuery,
  searchParamsFromQuery,
  securityClassAllows,
  searchTerms,
  termLikeBody,
  termLikePattern,
  termPieces,
  type DocSearchParams,
  type FolderState,
  type PdfOcrSummaryDto,
  type SearchHitDto,
  type SearchMatchPlace,
  type SearchNode,
  type SearchResultDto,
  type SearchSiblingDto,
  type SearchFacetsDto,
  SEARCH_EMPTY_VALUE,
} from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import type { Db } from "../../db/index.js";
import {
  FolderTree,
  isUuid,
  loadWipRule,
  projectAccess,
  requireProjectAdmin,
  userNames,
  type ProjectAccess,
} from "../../core/security/access.js";
import {
  attributeDefinitions,
  companies,
  fileVersions,
  files,
  folderGrants,
  folders,
  projectMembers,
  reviewFiles,
  reviews,
  users,
  versionOcr,
  versionTexts,
  wopiLocks,
  workflowInstances,
} from "../../db/schema.js";
import { badRequest, notFound } from "../../core/platform/http.js";
import { msg } from "../../i18n/index.js";
import { REPORT_TIME_ZONE } from "../../reports/datasets.js";
import { SUBJECT_REVIEW } from "../../workflow/review-types.js";
import { toFileDto } from "./mapper.js";
import { audit } from "../../core/platform/audit.js";
import { pdfOcrSummary, queuePdfOcrBackfill } from "../../previews/search-ocr.js";
import { folderDisplayPath } from "./path.js";
import { loadSecurityClasses } from "../../core/security/security-classes.js";

/**
 * SQL side of foldTr(): Turkish I letters become "i" before lower(), so matching does not
 * depend on the database collation (PGlite runs with the C locale). The trigram indexes of
 * migration 0061 are built on exactly these expressions: keep them in step.
 */
const fold = (expr: SQL) => sql`lower(translate(${expr}, 'İIıŞĞÜÖÇ', 'iiişğüöç'))`; // i18n-ok: Turkish case folding
const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Turkish letters in either case (the database may run with the C locale, where ~* folds ASCII only). */
const TR_CLASS: Record<string, string> = { i: "[iıİI]", ş: "[şŞ]", ğ: "[ğĞ]", ü: "[üÜ]", ö: "[öÖ]", ç: "[çÇ]" }; // i18n-ok: Turkish case folding

/**
 * A folded LIKE body (termLikeBody: `%`, `_`, `\` escapes) as a case-insensitive regular
 * expression for `~*` / regexp_instr on the raw text. The text is matched as stored: folding a
 * long text with translate() costs ~17 s per 50 MB, a regular expression ~1.5 s.
 */
export function likeBodyRegex(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\\" && i + 1 < body.length) {
      const next = body[++i]!;
      out += next.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (c === "%") out += i === 0 || i === body.length - 1 ? "" : ".*";
    else if (c === "_") out += ".";
    else out += TR_CLASS[c] ?? c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

/** Folder ids as one parameter, joined as a set (a hash semi-join, however many folders). */
export const inIds = (column: SQL | typeof files.folderId, ids: string[]) =>
  sql`${column} in (select unnest(string_to_array(${ids.join(",")}, ',')::uuid[]))`;

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const MAX_OFFSET = 100_000;
/** Raw characters read around a content match before tags are stripped. */
const WINDOW = 240;
/** Characters of clean excerpt kept on each side of the match. */
const EXCERPT_SIDE = 80;

/**
 * GET /projects/:pid/search — see DocSearchParams (packages/shared/src/documents/search.ts) and
 * docs/features/DOCUMENT_SEARCH.md. The query language: words (ANDed), AND / OR / NOT,
 * parentheses, * and "phrases"; each term is a part of the name, an attribute value or the text of
 * the current version. Folder permissions are applied in SQL: a file in a folder the caller cannot
 * read is never counted, ranked or excerpted.
 */
export async function searchRoutes(api: FastifyInstance, { db, jobs }: AppDeps) {
  // Counts beside the panel's filters and the live result count (#191).
  api.get<{ Params: { pid: string }; Querystring: Record<string, string | string[] | undefined> }>(
    "/projects/:pid/search/facets",
    async (req): Promise<SearchFacetsDto> => {
      const a = await projectAccess(db, req.params.pid, req.user!);
      return runSearchFacets(db, a, searchParamsFromQuery(req.query));
    },
  );

  api.get<{ Params: { pid: string }; Querystring: Record<string, string | string[] | undefined> }>(
    "/projects/:pid/search",
    async (req): Promise<SearchResultDto> => {
      const a = await projectAccess(db, req.params.pid, req.user!);
      const raw = req.query.q;
      const q = ((Array.isArray(raw) ? raw[0] : raw) ?? "").trim();
      if (q.length > 200) throw badRequest(msg("documents:errors.searchTooLong"));
      return runDocSearch(db, a, searchParamsFromQuery(req.query));
    },
  );

  // OCR of scanned PDFs (#191 B8): state, and the backfill of existing PDFs (project administrators).
  api.get<{ Params: { pid: string } }>("/projects/:pid/search/ocr", async (req): Promise<PdfOcrSummaryDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    return pdfOcrSummary(db, a.project.id);
  });
  api.post<{ Params: { pid: string } }>("/projects/:pid/search/ocr", async (req): Promise<PdfOcrSummaryDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    await queuePdfOcrBackfill(db, jobs, a.project.id);
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "search.ocr_backfill", targetType: "project", targetId: a.project.id });
    return pdfOcrSummary(db, a.project.id);
  });
}

/** Midnight of a calendar day (YYYY-MM-DD) in the reporting time zone, as an instant. */
export function dayStart(day: string, timeZone = REPORT_TIME_ZONE): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw badRequest(msg("documents:errors.searchBadDate", { value: day }));
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(guess)) throw badRequest(msg("documents:errors.searchBadDate", { value: day }));
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  );
  const asLocal = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return new Date(guess - (asLocal - guess));
}

/** Midnight after the day: the exclusive end of a "to" date. */
function dayEnd(day: string, timeZone = REPORT_TIME_ZONE): Date {
  dayStart(day, timeZone); // validates
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return dayStart(d.toISOString().slice(0, 10), timeZone);
}

/** Folders of the project with grants; the recycle bin also needs the deleted ones (for paths). */
async function loadTree(db: Db, projectId: string, withDeleted: boolean): Promise<FolderTree> {
  if (!withDeleted) return FolderTree.load(db, projectId);
  const rows = await db.select().from(folders).where(eq(folders.projectId, projectId));
  const ids = rows.map((r) => r.id);
  const grants = ids.length ? await db.select().from(folderGrants).where(inArray(folderGrants.folderId, ids)) : [];
  return new FolderTree(rows, grants, await loadWipRule(db, projectId), await loadSecurityClasses(db, projectId));
}

/** The ISO 19650 state a folder is in: its own or the nearest ancestor's. */
function folderState(tree: FolderTree, id: string): FolderState | null {
  for (const fid of tree.ancestry(id).reverse()) {
    const s = tree.byId.get(fid)?.state;
    if (s) return s;
  }
  return null;
}

export interface FolderScope {
  /** Folders whose files the caller may see. */
  view: string[];
  /** Folders where the caller sees only the files they uploaded (upload-only permission). */
  own: string[];
}

/** Folder scope after permissions, the scope options and the ISO state filter. */
export function folderScope(tree: FolderTree, a: ProjectAccess, p: DocSearchParams): FolderScope {
  const withSubs = p.subfolders !== false;
  let scope: Set<string> | null = null;
  if (p.folderId) {
    if (!isUuid(p.folderId) || !tree.byId.has(p.folderId) || !tree.visible(a.principal, p.folderId))
      throw notFound(msg("documents:entities.folder"));
    scope = new Set([p.folderId, ...(withSubs ? tree.descendants(p.folderId) : [])]);
  } else if (p.folderIds?.length) {
    // Selected folders (also from a shared saved search): folders the caller cannot see are skipped.
    scope = new Set();
    for (const id of p.folderIds.slice(0, 200)) {
      if (!isUuid(id) || !tree.byId.has(id) || !tree.visible(a.principal, id)) continue;
      scope.add(id);
      if (withSubs) for (const d of tree.descendants(id)) scope.add(d);
    }
  }
  const states = p.states?.length ? new Set<string>(p.states) : null;
  const view: string[] = [];
  const own: string[] = [];
  for (const id of tree.byId.keys()) {
    if (scope && !scope.has(id)) continue;
    if (states && !states.has(folderState(tree, id) ?? "")) continue;
    const perm = tree.permission(a.principal, id);
    if (can(perm.level, "view")) view.push(id);
    else if (perm.canUpload) own.push(id);
  }
  return { view, own };
}

/**
 * How a term is looked for in the files' text, through the full-text index (version_texts.tsv, GIN;
 * its words are folded and split at - _ . / , ; : like here). A word or a prefix ("istasyon",
 * "rapor*") is a prefix query; a phrase or a code ("zemin etüdü", "2D-K-401") is a phrase query of
 * its words in order, the last one a prefix ("2d <-> k <-> 401:*"): both are answered by the index
 * alone. A one-word term with an inner * ("ista*on") is checked against the words of the text (the
 * vector's lexemes). Anything else (inner wildcards in a phrase, odd punctuation) is checked exactly
 * with LIKE on the text; a term starting with * has no word start: LIKE alone, served by the pg_trgm
 * index on PostgreSQL.
 */
export function contentPlan(term: string): { tsquery: string | null; check: "none" | "lexeme" | "like" } {
  const f = foldTr(term).trim();
  const first = /^[\p{L}\p{N}]+/u.exec(f)?.[0] ?? null;
  if (!first) return { tsquery: null, check: "like" };
  if (f === first || f === `${first}*`) return { tsquery: `${first}:*`, check: "none" };
  if (/^[\p{L}\p{N}*]+$/u.test(f)) return { tsquery: `${first}:*`, check: "lexeme" };
  const words = f.split(/[^\p{L}\p{N}*]+/u).filter(Boolean);
  const plain = words.every((w, i) => (i === words.length - 1 ? /^[\p{L}\p{N}]+\*?$/u : /^[\p{L}\p{N}]+$/u).test(w));
  if (plain && words.length <= 16) return { tsquery: words.map((w, i) => (i === words.length - 1 ? `${w.replace(/\*$/, "")}:*` : w)).join(" <-> "), check: "none" };
  return { tsquery: `${first}:*`, check: "like" };
}

/**
 * The text conditions of a search, one common table expression per term: each is computed once
 * per query however often the term is used (in the filter, the match badges and the ranking).
 */
class ContentSets {
  readonly ctes: ReturnType<ReturnType<Db["$with"]>["as"]>[] = [];
  private readonly byTerm = new Map<string, SQL>();
  constructor(private readonly db: Db) {}

  /** `file_versions.id in (versions whose text holds the term)`. */
  has(term: string): SQL {
    const known = this.byTerm.get(term);
    if (known) return known;
    const plan = contentPlan(term);
    const pattern = termLikePattern(term);
    const conds: SQL[] = [];
    if (plan.tsquery) conds.push(sql`${versionTexts.tsv} @@ to_tsquery('simple', ${plan.tsquery})`);
    if (plan.check === "lexeme")
      conds.push(sql`exists (select 1 from unnest(${versionTexts.tsv}) as lx where lx.lexeme like ${pattern.slice(1)})`);
    if (plan.check === "like") conds.push(sql`${versionTexts.content} ~* ${likeBodyRegex(pattern.slice(1, -1))}`);
    const cte = this.db
      .$with(`text_hits_${this.ctes.length}`)
      .as(this.db.select({ vid: versionTexts.versionId }).from(versionTexts).where(and(...conds)));
    this.ctes.push(cte);
    const ref = sql`${fileVersions.id} in (select ${cte.vid} from ${cte})`;
    this.byTerm.set(term, ref);
    return ref;
  }
}

/** The search terms of one query term, as conditions per place. */
function termConditions(term: string, sets: ContentSets | null) {
  const pattern = termLikePattern(term);
  const name = sql`${fold(sql`${files.name}`)} like ${pattern}`;
  // attributes::text holds the keys too: it only narrows (trigram index), the values decide.
  const values = sql`exists (select 1 from jsonb_each_text(${files.attributes}) as kv(key, value) where ${fold(sql`kv.value`)} like ${pattern})`;
  const attribute = /["\\]/.test(term) ? values : sql`(${fold(sql`${files.attributes}::text`)} like ${pattern} and ${values})`;
  return { name, attribute, text: sets ? sets.has(term) : null };
}

function nodeCondition(node: SearchNode, sets: ContentSets | null): SQL {
  if (node.kind === "term") {
    const c = termConditions(node.text, sets);
    return or(c.name, c.attribute, ...(c.text ? [c.text] : []))!;
  }
  if (node.kind === "not") return not(nodeCondition(node.item, sets));
  const parts = node.items.map((n) => nodeCondition(n, sets));
  return (node.kind === "and" ? and(...parts) : or(...parts))!;
}

/** Prefix query of the words of the terms, for ts_rank (letters and digits only: safe to_tsquery input). */
function rankQuery(terms: string[]): string | null {
  const words = [...new Set(terms.flatMap((t) => foldTr(t).split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 2))].slice(0, 12);
  return words.length ? words.map((w) => `${w}:*`).join(" | ") : null;
}

/**
 * The SQL condition on the files' security class (#279): own class (files.security_class) or, when
 * unset, the folder's inherited class. Keeps the classes the caller may see and, when given, the
 * chosen ones. Null when nothing is to be filtered.
 */
export function securityClassCondition(tree: FolderTree, a: ProjectAccess, folderIds: string[], chosen?: string[]): SQL | null {
  const hidden = new Set(tree.classes.filter((c) => c.hideFromOthers && !securityClassAllows(c, a.principal)).map((c) => c.code));
  if (!hidden.size && !chosen?.length) return null;
  const wanted = (code: string) => !hidden.has(tree.securityClass(code).code) && (!chosen?.length || chosen.includes(code));
  const codes = tree.classes.map((c) => c.code).filter(wanted);
  const folders = [...new Set(folderIds)].filter((id) => tree.byId.has(id) && wanted(tree.folderClassCode(id)));
  // A code no longer in the list counts as the most restricted class.
  const top = tree.classes[tree.classes.length - 1]!;
  const unknownOk = !chosen?.length && !hidden.has(top.code);
  const own = codes.length ? sql`${files.securityClass} = ${anyOf(codes)}` : sql`false`;
  const unknown = unknownOk ? sql` or (${files.securityClass} <> all(string_to_array(${tree.classes.map((c) => c.code).join(",")}, ',')))` : sql``;
  const inherited = folders.length ? sql`(${files.securityClass} is null and ${inIds(files.folderId, folders)})` : sql`false`;
  return sql`(${own}${unknown} or ${inherited})`;
}

/** `= any(…)` of a short list of codes (one parameter). */
const anyOf = (values: string[]) => sql`any(string_to_array(${values.map((v) => v.replace(/,/g, "")).join(",")}, ','))`;

/** The SQL condition of a search (scope, permissions, query, each filter by key); null: no folder in scope. */
async function prepareSearch(
  db: Db,
  a: ProjectAccess,
  p: DocSearchParams,
  ctx: { tree: FolderTree; node: SearchNode | null; sets: ContentSets | null; trash: boolean; defs: () => Promise<{ name: string; type: string }[]> },
) {
  const { tree, node, sets, trash, defs } = ctx;
  const projectId = a.project.id;
  const scope = folderScope(tree, a, p);
  if (!scope.view.length && !scope.own.length) return null;

  const access = [
    ...(scope.view.length ? [inIds(files.folderId, scope.view)] : []),
    ...(scope.own.length ? [and(inIds(files.folderId, scope.own), eq(files.createdBy, a.user.id))!] : []),
  ];
  const where: (SQL | undefined)[] = [
    eq(files.projectId, projectId),
    trash ? isNotNull(files.deletedAt) : isNull(files.deletedAt),
    or(...access),
  ];
  if (node) where.push(nodeCondition(node, sets));
  const filters = new Map<string, SQL>();
  const filter = (key: string, cond: SQL | undefined) => {
    if (!cond) return;
    const known = filters.get(key);
    filters.set(key, known ? and(known, cond)! : cond);
  };

  if (p.ext?.length) filter("ext", or(...p.ext.map((e) => sql`lower(${files.name}) like ${`%.${likeEscape(e.toLowerCase())}`}`)));

  const attrFilters = Object.entries(p.attrs ?? {}).filter(([, v]) => v?.trim());
  // Several values of one attribute (#191: list attributes as a multi-select, "" for "empty").
  for (const [name, values] of Object.entries(p.attrValues ?? {}).slice(0, 30)) {
    const list = [...new Set(values)].slice(0, 100);
    if (!name.trim() || !list.length) continue;
    const raw = sql`${files.attributes} ->> ${name}::text`;
    const conds: SQL[] = [];
    const given = list.filter((v) => v !== SEARCH_EMPTY_VALUE && v.trim());
    if (given.length) conds.push(sql`${fold(raw)} = any(string_to_array(${given.map((v) => foldTr(v.trim())).join("\u001f")}, chr(31)))`);
    if (list.includes(SEARCH_EMPTY_VALUE)) conds.push(sql`coalesce(${raw}, '') = ''`);
    filter(`attr:${name}`, or(...conds));
  }
  if (attrFilters.length) {
    const types = new Map((await defs()).map((d) => [d.name, d.type]));
    for (const [name, value] of attrFilters) {
      const field = fold(sql`${files.attributes} ->> ${name}::text`);
      const exact = ["list", "date", "number"].includes(types.get(name) ?? "text");
      filter(`attr:${name}`, exact ? sql`${field} = ${foldTr(value.trim())}` : sql`${field} like ${`%${likeEscape(foldTr(value.trim()))}%`}`);
    }
  }

  if (p.suitability?.length) filter("suitability", sql`upper(${fileVersions.suitabilityCode}) = ${anyOf(p.suitability.map((s) => s.toUpperCase()))}`);
  // Security class (#279): files of a class hidden from the caller are always left out; the filter keeps the chosen classes.
  const classFolders = [...scope.view, ...scope.own];
  const hiddenClasses = securityClassCondition(tree, a, classFolders);
  if (hiddenClasses) where.push(hiddenClasses);
  if (p.securityClasses?.length) filter("securityClass", securityClassCondition(tree, a, classFolders, p.securityClasses) ?? undefined);
  if (p.revision?.trim()) {
    const rev = likeEscape(foldTr(p.revision.trim())).replace(/\*+/g, "%");
    filter("revision", sql`${fold(sql`${fileVersions.revisionCode}`)} like ${rev}`);
  }
  if (p.uploadedBy?.length) {
    const ids = p.uploadedBy.filter(isUuid);
    filter("uploadedBy", ids.length ? inIds(sql`${fileVersions.uploadedBy}`, ids) : sql`false`);
  }
  if (p.companies?.length) {
    const ids = p.companies.filter(isUuid);
    filter(
      "companies",
      ids.length
        ? sql`exists (select 1 from ${users} u left join ${projectMembers} pm on pm.user_id = u.id and pm.project_id = ${projectId}
            where u.id = ${fileVersions.uploadedBy} and coalesce(pm.company_id, u.company_id) in (select unnest(string_to_array(${ids.join(",")}, ',')::uuid[])))`
        : sql`false`,
    );
  }
  const updated = sql`greatest(${fileVersions.uploadedAt}, coalesce(${fileVersions.codesSetAt}, ${fileVersions.uploadedAt}))`;
  if (p.updatedFrom) filter("updated", sql`${updated} >= ${dayStart(p.updatedFrom).toISOString()}`);
  if (p.updatedTo) filter("updated", sql`${updated} < ${dayEnd(p.updatedTo).toISOString()}`);
  if (p.addedFrom || p.addedTo) {
    const conds: SQL[] = [sql`v2.file_id = ${files.id}`];
    if (p.addedFrom) conds.push(sql`v2.uploaded_at >= ${dayStart(p.addedFrom).toISOString()}`);
    if (p.addedTo) conds.push(sql`v2.uploaded_at < ${dayEnd(p.addedTo).toISOString()}`);
    filter("added", sql`exists (select 1 from ${fileVersions} v2 where ${sql.join(conds, sql` and `)})`);
  }
  if (p.version?.trim()) {
    const m = /^(\d{1,6})(?:\s*-\s*(\d{1,6}))?$/.exec(p.version.trim());
    if (!m) throw badRequest(msg("documents:errors.searchBadVersion", { value: p.version }));
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    filter("version", sql`${files.currentVersion} between ${Math.min(lo, hi)} and ${Math.max(lo, hi)}`);
  }
  if (p.review?.length) {
    const reviewed = sql`from ${reviewFiles} rf join ${reviews} r on r.id = rf.review_id
      join ${workflowInstances} wi on wi.subject_type = ${SUBJECT_REVIEW} and wi.subject_id = r.id
      where (rf.file_version_id = ${fileVersions.id} or rf.copied_version_id = ${fileVersions.id}) and wi.status <> 'cancelled'`;
    const conds: SQL[] = [];
    const outcomes = p.review.filter((r) => r !== "pending" && r !== "none");
    if (outcomes.length)
      conds.push(sql`(select rf.final_status ${reviewed} and rf.final_status is not null order by coalesce(rf.decided_at, r.created_at) desc limit 1) = ${anyOf(outcomes)}`);
    if (p.review.includes("pending"))
      conds.push(sql`exists (select 1 ${reviewed} and rf.file_version_id = ${fileVersions.id} and wi.status = 'running' and rf.stopped_at_step is null)`);
    if (p.review.includes("none")) conds.push(sql`not exists (select 1 ${reviewed})`);
    filter("review", or(...conds));
  }
  if (p.locked) filter("locked", sql`exists (select 1 from ${wopiLocks} l where l.file_id = ${files.id} and l.expires_at > now())`);

  // Naming standard fields (#191 B7): codes of one field ORed, fields ANDed (GIN on name_fields).
  for (const [field, values] of Object.entries(p.codes ?? {}).slice(0, 30)) {
    const codes = [...new Set((values ?? []).map((v) => v.trim()).filter(Boolean))].slice(0, 50);
    if (!field.trim() || !codes.length) continue;
    filter(`code:${field}`, or(...codes.map((c) => sql`${files.nameFields} @> ${JSON.stringify({ [field]: c })}::jsonb`)));
  }
  // "Only the latest revision" (#191): of the files of one document (review copies share the
  // container), the one whose current version changed last.
  if (p.latestRevision)
    filter(
      "latest",
      sql`not exists (select 1 from ${files} f2 join ${fileVersions} v3 on v3.file_id = f2.id and v3.version = f2.current_version
        where f2.container_id = ${files.containerId} and f2.id <> ${files.id} and f2.deleted_at is null
          and (greatest(v3.uploaded_at, coalesce(v3.codes_set_at, v3.uploaded_at)), f2.id::text)
            > (greatest(${fileVersions.uploadedAt}, coalesce(${fileVersions.codesSetAt}, ${fileVersions.uploadedAt})), ${files.id}::text))`,
    );

  const all = [...filters.values()];
  return {
    condition: and(...where, ...all)!,
    /** The condition without one filter: facet counts of a filter ignore its own selection. */
    without: (...skip: string[]) => and(...where, ...[...filters.entries()].filter(([k]) => !skip.includes(k)).map(([, c]) => c))!,
    /** One filter's own condition. */
    only: (key: string) => filters.get(key)!,
    filterKeys: [...filters.keys()],
  };
}

/** A query that cannot be read is an error, never "every file" (#191: "AND", "(("). */
function assertReadableQuery(q: string): void {
  const invalid = q ? checkSearchQuery(q) : null;
  if (!invalid) return;
  const detail =
    invalid.error === "operator"
      ? msg("documents:errors.searchQueryOperator", { token: invalid.token ?? "" })
      : invalid.error === "parens"
        ? msg("documents:errors.searchQueryParens")
        : msg("documents:errors.searchQueryEmpty");
  throw badRequest(msg("documents:errors.searchQueryInvalid", { detail }));
}

/** Files read for facet counts at most (a larger scope counts the first ones; `total` stays exact). */
const FACET_ROWS_MAX = 50_000;
/** Values listed per facet at most (revisions and text attributes: the most used). */
const FACET_VALUES_MAX = 200;
const FACET_TEXT_VALUES_MAX = 50;

/**
 * Facet counts (#191 filters 6, 8): one query reads the files in scope that match the text and the
 * filters that are not facets, with one flag per facet filter; the counts of a facet are taken over
 * the files passing every other filter, so a filter's own choice never hides its other values.
 */
export async function runSearchFacets(db: Db, a: ProjectAccess, p: DocSearchParams): Promise<SearchFacetsDto> {
  const q = p.q?.trim() ?? "";
  if (q.length > 200) throw badRequest(msg("documents:errors.searchTooLong"));
  assertReadableQuery(q);
  const trash = !!p.trash;
  if (trash) requireProjectAdmin(a);
  const projectId = a.project.id;
  const out: SearchFacetsDto = { total: 0, ext: [], states: [], suitability: [], revisions: [], uploadedBy: [], companies: [], attrs: {}, codes: {} };
  const tree = await loadTree(db, projectId, trash);
  const node = q ? parseSearchQuery(q) : null;
  const sets = p.content !== false ? new ContentSets(db) : null;
  const defsRows = await attributeTypes(db, projectId);
  // The states filter is part of the folder scope: counted here per row instead.
  const prepared = await prepareSearch(db, a, { ...p, states: undefined }, { tree, node, sets, trash, defs: async () => defsRows });
  if (!prepared) return out;
  const keys = prepared.filterKeys;
  const flags: Record<string, SQL<boolean>> = {};
  keys.forEach((k, i) => (flags[`f${i}`] = sql<boolean>`(${prepared.only(k)})`));
  const versionJoin = and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion));
  const base = sets?.ctes.length ? db.with(...sets.ctes) : db;
  const rows = (await base
    .select({
      folderId: files.folderId,
      name: files.name,
      documentCode: files.documentCode,
      attributes: files.attributes,
      nameFields: files.nameFields,
      suitability: fileVersions.suitabilityCode,
      revision: fileVersions.revisionCode,
      uploadedBy: fileVersions.uploadedBy,
      company: sql<string | null>`(select coalesce(pm.company_id, u.company_id) from ${users} u
        left join ${projectMembers} pm on pm.user_id = u.id and pm.project_id = ${projectId} where u.id = ${fileVersions.uploadedBy})`,
      ...flags,
    })
    .from(files)
    .innerJoin(fileVersions, versionJoin)
    .where(prepared.without(...keys))
    .limit(FACET_ROWS_MAX)) as unknown as (Record<string, unknown> & {
    folderId: string;
    name: string;
    documentCode: string | null;
    attributes: Record<string, string> | null;
    nameFields: Record<string, string> | null;
    suitability: string | null;
    revision: string | null;
    uploadedBy: string | null;
    company: string | null;
  })[];

  const states = p.states?.length ? new Set<string>(p.states) : null;
  const stateOf = new Map<string, string | null>();
  const rowState = (folderId: string) => {
    if (!stateOf.has(folderId)) stateOf.set(folderId, folderState(tree, folderId));
    return stateOf.get(folderId) ?? null;
  };
  /** Passes every facet filter but `skip` ("states" or a filter key). */
  const passes = (r: (typeof rows)[number], skip: string | null) =>
    (skip === "states" || !states || states.has(rowState(r.folderId) ?? "")) && keys.every((k, i) => k === skip || r[`f${i}`] === true);
  const tally = (skip: string | null, valuesOf: (r: (typeof rows)[number]) => (string | null | undefined)[]) => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (!passes(r, skip)) continue;
      for (const v of valuesOf(r)) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((x, y) => y.count - x.count || x.value.localeCompare(y.value, "tr"));
  };
  const keyOf = (k: string) => (keys.includes(k) ? k : null);
  const matched = rows.filter((r) => passes(r, null));
  // Grouped by document code, the count is of documents, like the results.
  out.total = p.group ? new Set(matched.map((r) => foldTr(r.documentCode || r.name.replace(/\.[^.]*$/, "")))).size : matched.length;
  if (rows.length >= FACET_ROWS_MAX && !p.group) {
    const [counted] = await base.select({ n: sql<number>`count(*)::int` }).from(files).innerJoin(fileVersions, versionJoin).where(prepared.condition);
    out.total = Number(counted?.n ?? out.total);
  }
  const extOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : null);
  out.ext = tally(keyOf("ext"), (r) => [extOf(r.name)]).slice(0, FACET_VALUES_MAX);
  out.states = tally("states", (r) => [rowState(r.folderId)]);
  out.suitability = tally(keyOf("suitability"), (r) => [r.suitability?.toUpperCase()]).slice(0, FACET_VALUES_MAX);
  out.revisions = tally(keyOf("revision"), (r) => [r.revision]).slice(0, FACET_TEXT_VALUES_MAX);
  out.uploadedBy = tally(keyOf("uploadedBy"), (r) => [r.uploadedBy]).slice(0, FACET_VALUES_MAX);
  out.companies = tally(keyOf("companies"), (r) => [r.company]).slice(0, FACET_VALUES_MAX);
  const names = await userNames(db, out.uploadedBy.map((u) => u.value));
  for (const u of out.uploadedBy) u.label = names.get(u.value) ?? "—";
  const companyIds = out.companies.map((c) => c.value).filter(isUuid);
  if (companyIds.length) {
    const named = new Map((await db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, companyIds))).map((c) => [c.id, c.name]));
    for (const c of out.companies) c.label = named.get(c.value) ?? "—";
  }
  for (const d of defsRows) {
    if (d.type !== "list" && d.type !== "text") continue;
    const values = tally(keyOf(`attr:${d.name}`), (r) => [r.attributes?.[d.name]?.trim() || SEARCH_EMPTY_VALUE]);
    if (values.length) out.attrs[d.name] = values.slice(0, d.type === "text" ? FACET_TEXT_VALUES_MAX : FACET_VALUES_MAX);
  }
  const fieldNames = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.nameFields ?? {})) fieldNames.add(k);
  for (const f of [...fieldNames].slice(0, 40)) {
    const values = tally(keyOf(`code:${f}`), (r) => [r.nameFields?.[f]]);
    if (values.length) out.codes[f] = values.slice(0, FACET_VALUES_MAX);
  }
  return out;
}

/** Attribute definitions of the project (name, type). */
function attributeTypes(db: Db, projectId: string) {
  return db
    .select({ name: attributeDefinitions.name, type: attributeDefinitions.type })
    .from(attributeDefinitions)
    .where(eq(attributeDefinitions.projectId, projectId));
}

/** The search itself: also used by saved searches and tools. Throws 400/403/404 like the route. */
export async function runDocSearch(db: Db, a: ProjectAccess, p: DocSearchParams): Promise<SearchResultDto> {
  const q = p.q?.trim() ?? "";
  if (q.length > 200) throw badRequest(msg("documents:errors.searchTooLong"));
  const limit = Math.min(Math.max(p.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.min(Math.max(p.offset ?? 0, 0), MAX_OFFSET);
  const trash = !!p.trash;
  if (trash) requireProjectAdmin(a);
  const content = p.content !== false;
  const projectId = a.project.id;
  assertReadableQuery(q);

  const tree = await loadTree(db, projectId, trash);
  const node = q ? parseSearchQuery(q) : null;
  const terms = searchTerms(node);
  const empty: SearchResultDto = { results: [], truncated: false, total: 0, offset, limit, terms };
  const sets = content ? new ContentSets(db) : null;
  const prepared = await prepareSearch(db, a, p, { tree, node, sets, trash, defs: () => attributeTypes(db, projectId) });
  if (!prepared) return empty;
  const { condition } = prepared;
  const versionJoin = and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion));

  // Where each positive term matched (for the badges, the ranking and the excerpt).
  const positive = terms.map((t) => termConditions(t, sets));
  const hit = (pick: (c: (typeof positive)[number]) => SQL | null) => {
    const parts = positive.map(pick).filter((x): x is SQL => !!x);
    return parts.length ? sql`(${or(...parts)})` : sql`false`;
  };
  const nameHit = hit((c) => c.name);
  const attrHit = hit((c) => c.attribute);
  const textHit = hit((c) => c.text);
  // Ranking: the document code or the name (without extension) equal to a term first, then starting
  // with one; then matches in the name before attributes before the text (#191: "K-401" on top).
  const baseName = sql`regexp_replace(${files.name}, ${"\\.[^.]*$"}, '')`;
  const codeKey = fold(sql`coalesce(${files.documentCode}, '')`);
  const whole = (suffix: string) =>
    terms.length
      ? sql`(${or(...terms.map((t) => sql`(${fold(baseName)} like ${termLikeBody(t) + suffix} or ${codeKey} like ${termLikeBody(t) + suffix})`))})`
      : sql`false`;
  const exactHit = whole("");
  const prefixHit = whole("%");
  const tsq = content ? rankQuery(terms) : null;
  // Normalisation 32: rank / (rank + 1), below 1, so it only orders files within one tier.
  const textRank = tsq ? sql`coalesce(ts_rank(${versionTexts.tsv}, to_tsquery('simple', ${tsq}), 32), 0)` : sql`0`;
  const score = sql`((case when ${exactHit} then 1000 else 0 end) + (case when ${prefixHit} then 200 else 0 end)
    + (case when ${nameHit} then 100 else 0 end) + (case when ${attrHit} then 30 else 0 end)
    + (case when ${textHit} then 10 else 0 end) + ${textRank} * 5)`;

  const sort = p.sort ?? (terms.length ? "relevance" : "name");
  const dir = p.dir ?? (sort === "name" ? "asc" : "desc");
  const by = dir === "asc" ? asc : desc;
  const nameKey = fold(sql`${files.name}`);
  const order: SQL[] =
    sort === "relevance" && terms.length
      ? [by(score), desc(fileVersions.uploadedAt), asc(nameKey)]
      : sort === "date"
        ? [by(fileVersions.uploadedAt), asc(nameKey)]
        : sort === "size"
          ? [by(fileVersions.size), asc(nameKey)]
          : [by(nameKey), by(files.name)];

  const base = () => (sets?.ctes.length ? db.with(...sets.ctes) : db);
  type Hit = { vid: string; nameHit: boolean; attrHit: boolean; textHit: boolean; total: number; key?: string };
  let hits: Hit[];
  let total: number;
  /** Grouped search: the other matching files of each document on the page, best first. */
  const siblingsOf = new Map<string, { vid: string }[]>();
  if (p.group) {
    // One result per document (#191: the PDF and the DWG of one code): the best match of each group,
    // ranked where it would be ranked alone; the group's other files come with it.
    const groupKey = fold(sql`coalesce(nullif(${files.documentCode}, ''), ${baseName})`);
    const ordered = sql.join([...order, asc(files.id)], sql`, `);
    const matched = () =>
      base()
        .select({
          vid: sql<string>`${fileVersions.id}`.as("vid"),
          nameHit: sql<boolean>`${nameHit}`.as("name_hit"),
          attrHit: sql<boolean>`${attrHit}`.as("attr_hit"),
          textHit: sql<boolean>`${textHit}`.as("text_hit"),
          key: sql<string>`${groupKey}`.as("group_key"),
          pos: sql<number>`row_number() over (order by ${ordered})`.as("pos"),
          rank: sql<number>`row_number() over (partition by ${groupKey} order by ${ordered})`.as("group_rank"),
        })
        .from(files)
        .innerJoin(fileVersions, versionJoin)
        .leftJoin(versionTexts, eq(versionTexts.versionId, fileVersions.id))
        .where(condition)
        .as("m");
    const m = matched();
    hits = await db
      .select({ vid: m.vid, nameHit: m.nameHit, attrHit: m.attrHit, textHit: m.textHit, key: m.key, total: sql<number>`(count(*) over ())::int` })
      .from(m)
      .where(sql`${m.rank} = 1`)
      .orderBy(m.pos)
      .limit(limit)
      .offset(offset);
    total = Number(hits[0]?.total ?? 0);
    if (!hits.length && offset > 0) {
      const c = matched();
      const [counted] = await db.select({ total: sql<number>`count(*)::int` }).from(c).where(sql`${c.rank} = 1`);
      total = Number(counted?.total ?? 0);
    }
    if (hits.length) {
      const s2 = matched();
      const keys = [...new Set(hits.map((h) => h.key!))];
      const more = await db
        .select({ vid: s2.vid, key: s2.key })
        .from(s2)
        .where(and(sql`${s2.rank} > 1`, sql`${s2.key} = any(string_to_array(${keys.join("\u001f")}, chr(31)))`))
        .orderBy(s2.pos)
        .limit(limit * 4);
      for (const r of more) siblingsOf.set(r.key, [...(siblingsOf.get(r.key) ?? []), { vid: r.vid }]);
    }
  } else {
    // One statement: the matches, their number (window count) and the page, as narrow rows (ids and
    // flags) so sorting many matches stays cheap; the page's records are read afterwards.
    hits = await base()
      .select({
        vid: fileVersions.id,
        nameHit: sql<boolean>`${nameHit}`,
        attrHit: sql<boolean>`${attrHit}`,
        textHit: sql<boolean>`${textHit}`,
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(files)
      .innerJoin(fileVersions, versionJoin)
      .leftJoin(versionTexts, eq(versionTexts.versionId, fileVersions.id))
      .where(condition)
      .orderBy(...order, asc(files.id))
      .limit(limit)
      .offset(offset);
    total = Number(hits[0]?.total ?? 0);
    if (!hits.length && offset > 0) {
      const [counted] = await base()
        .select({ total: sql<number>`count(*)::int` })
        .from(files)
        .innerJoin(fileVersions, versionJoin)
        .where(condition);
      total = Number(counted?.total ?? 0);
    }
  }
  if (!hits.length) return { ...empty, total };
  const siblingIds = [...siblingsOf.values()].flat().map((x) => x.vid);
  const records = await db
    .select()
    .from(files)
    .innerJoin(fileVersions, eq(fileVersions.fileId, files.id))
    .where(inArray(fileVersions.id, [...hits.map((h) => h.vid), ...siblingIds]));
  const byVersion = new Map(records.map((r) => [r.file_versions.id, r]));
  const rows = hits.flatMap((h) => {
    const r = byVersion.get(h.vid);
    return r ? [{ ...r, nameHit: h.nameHit, attrHit: h.attrHit, textHit: h.textHit, key: h.key }] : [];
  });
  const siblingDto = (vid: string): SearchSiblingDto[] => {
    const r = byVersion.get(vid);
    if (!r) return [];
    const folderPath = tree.byId.has(r.files.folderId) ? folderDisplayPath(tree, r.files.folderId) : "";
    return [{ id: r.files.id, name: r.files.name, versionId: r.file_versions.id, folderId: r.files.folderId, folderPath }];
  };

  const names = await userNames(db, rows.map((r) => r.file_versions.uploadedBy));
  const textVersions = rows.filter((r) => r.textHit).map((r) => r.file_versions.id);
  const excerpts = await textExcerpts(db, textVersions, terms);
  // Excerpts on pages read by OCR (#191 B8) get the "OCR" badge.
  const paged = [...excerpts.entries()].filter(([, e]) => e.page).map(([vid]) => vid);
  const ocrPages = new Map<string, Set<string>>();
  if (paged.length)
    for (const o of await db
      .select({ vid: versionOcr.versionId, pages: sql<string[]>`array(select jsonb_object_keys(${versionOcr.pageTexts}))` })
      .from(versionOcr)
      .where(inArray(versionOcr.versionId, paged)))
      ocrPages.set(o.vid, new Set(o.pages));
  const results: SearchHitDto[] = rows.map((r) => {
    const matchedIn: SearchMatchPlace[] = [];
    if (r.nameHit) matchedIn.push("name");
    if (r.attrHit) matchedIn.push("attribute");
    if (r.textHit) matchedIn.push("content");
    const ex = excerpts.get(r.file_versions.id);
    return {
      ...toFileDto(r.files, r.file_versions, names, tree.byId.has(r.files.folderId) ? tree : undefined),
      folderPath: tree.byId.has(r.files.folderId) ? folderDisplayPath(tree, r.files.folderId) : "",
      ...(ex && { snippet: ex.snippet }),
      ...(ex?.page && { page: ex.page }),
      ...(ex?.page && ocrPages.get(r.file_versions.id)?.has(String(ex.page)) && { ocr: true }),
      ...(terms.length && { matchedIn }),
      ...(trash && r.files.deletedAt && { deletedAt: r.files.deletedAt.toISOString() }),
      ...(p.group && r.key && siblingsOf.has(r.key) && { siblings: siblingsOf.get(r.key)!.flatMap((x) => siblingDto(x.vid)) }),
    };
  });
  return { results, truncated: offset + results.length < total, total, offset, limit, terms };
}

/**
 * A clean excerpt around the first match of the terms in each version's text, and the PDF page
 * (pages are separated by form feeds, src/previews/service.ts). fold() keeps positions: translate
 * and lower map one character to one.
 */
async function textExcerpts(db: Db, versionIds: string[], terms: string[]): Promise<Map<string, { snippet: string; page?: number }>> {
  // The first piece of each term; a code ("K-401") also by its longest part, for "K_401" in the text.
  const pieces = [
    ...new Set([
      ...terms.flatMap((t) => termPieces(t).slice(0, 1)),
      ...terms.flatMap((t) => (/[-_./\\]/.test(t) ? foldTr(t).split(/[^\p{L}\p{N}]+/u).sort((x, y) => y.length - x.length).slice(0, 1) : [])),
    ]),
  ]
    .filter((pc) => pc.length > 0)
    .slice(0, 8);
  if (!versionIds.length || !pieces.length) return new Map();
  // The first match of any piece, on the text as stored (no folding of megabytes of text).
  const at = sql`regexp_instr(v.content, ${pieces.map((pc) => likeBodyRegex(likeEscape(pc))).join("|")}, 1, 1, 0, 'i')`;
  const result = await db.execute<{ version_id: string; source: string; pos: number; win: string; breaks: number }>(sql`
    select t.version_id, t.source, t.pos,
      substr(t.content, greatest(t.pos - ${WINDOW}, 1), ${WINDOW * 2}) as win,
      length(left(t.content, t.pos)) - length(replace(left(t.content, t.pos), chr(12), '')) as breaks
    from (select v.version_id, v.source, v.content, ${at} as pos
      from ${versionTexts} v
      where ${inIds(sql`v.version_id`, versionIds)}) t`);
  const raw = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { version_id: string; source: string; pos: number; win: string; breaks: number }[];
  const rows = raw.map((r) => ({ versionId: r.version_id, source: r.source, pos: r.pos, window: r.win, breaks: r.breaks }));
  const out = new Map<string, { snippet: string; page?: number }>();
  for (const r of rows) {
    const pos = Number(r.pos);
    if (!pos) continue;
    const startsAtTop = pos <= WINDOW + 1;
    const clean = cleanExcerpt(r.window);
    const f = foldTr(clean);
    let hitAt = -1;
    for (const pc of pieces) {
      hitAt = f.indexOf(pc);
      if (hitAt >= 0) break;
    }
    if (hitAt < 0) hitAt = Math.min(clean.length, startsAtTop ? 0 : WINDOW);
    let from = Math.max(0, hitAt - EXCERPT_SIDE);
    let to = Math.min(clean.length, hitAt + EXCERPT_SIDE * 2);
    // Cut at word boundaries.
    if (from > 0) {
      const sp = clean.indexOf(" ", from);
      if (sp >= 0 && sp < hitAt) from = sp + 1;
    }
    if (to < clean.length) {
      const sp = clean.lastIndexOf(" ", to);
      if (sp > hitAt) to = sp;
    }
    const lead = from > 0 || !startsAtTop ? "…" : "";
    const tail = to < clean.length || r.window.length >= WINDOW * 2 ? "…" : "";
    const snippet = `${lead}${clean.slice(from, to).trim()}${tail}`;
    out.set(r.versionId, { snippet, ...(r.source === "pdf" && { page: Number(r.breaks) + 1 }) });
  }
  return out;
}
