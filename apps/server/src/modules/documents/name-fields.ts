/**
 * Search by naming standard fields (issue #191 B7, docs/features/DOCUMENT_SEARCH.md).
 *
 * Each file keeps the fields its name gives under the standard that applies to its folder
 * (files.name_fields: { Disiplin: "01", Aşama: "K" }, {} when the name follows no standard).
 * Upload, rename, move and copy write them with the document code (cde/document-code.ts); any other
 * rename or move clears them (trigger files_name_fields_reset) and so does a change of a standard,
 * of a folder's standard or of the container standard. The "name_fields_index" job (bulk lane) reads
 * the names that are not read yet, in batches; it is idempotent and also fills existing files.
 *
 * `GET /projects/:pid/search/name-fields` lists the fields the search panel offers as filters.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { nameFields as standardNameFields, type NamingStandard, type SearchNameFieldDto, type SearchNameFieldsDto } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import type { Db } from "../../db/index.js";
import { files, folders, jobs, namingStandards, projectCdeSettings } from "../../db/schema.js";
import { FolderTree, projectAccess } from "../../core/security/access.js";
import { loadStandards, nameFieldsOf, standardOf } from "../../cde/document-code.js";
import type { JobQueue, JobRow } from "../../jobs/queue.js";
import { folderScope, inIds } from "./search.js";

export const NAME_FIELDS_JOB = "name_fields_index";
const BATCH = 500;
/** Values of a free-text field offered in the panel. */
const TEXT_VALUES_MAX = 300;

/** Queues the index job for a project (or all projects) unless one is already waiting. */
export async function queueNameFieldsIndex(db: Db, projectId: string | null = null): Promise<void> {
  const waiting = await db
    .select({ id: jobs.id, payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.kind, NAME_FIELDS_JOB), eq(jobs.status, "queued")));
  if (waiting.some((j) => !j.payload.projectId || j.payload.projectId === projectId)) return;
  // A plain row: the queue's poller starts it (no JobQueue needed by settings and folder routes).
  await db.insert(jobs).values({ kind: NAME_FIELDS_JOB, payload: projectId ? { projectId } : {} });
}

/**
 * A standard, a folder's standard or the container standard changed: every name of the project is
 * read again (cleared now, so a stale field never matches; filled by the job).
 */
export async function invalidateNameFields(db: Db, projectId: string): Promise<void> {
  await db.update(files).set({ nameFields: null }).where(and(eq(files.projectId, projectId), isNotNull(files.nameFields)));
  await queueNameFieldsIndex(db, projectId);
}

export interface NameFieldsIndexReport {
  files: number;
  projects: number;
}

/** Reads the names not read yet (name_fields IS NULL), batched. Idempotent and safe to run again. */
export async function runNameFieldsIndex(db: Db, opts: { projectId?: string | null; batchSize?: number } = {}): Promise<NameFieldsIndexReport> {
  const batchSize = Math.max(1, opts.batchSize ?? BATCH);
  const projectIds = opts.projectId
    ? [opts.projectId]
    : (await db.selectDistinct({ id: files.projectId }).from(files).where(isNull(files.nameFields))).map((r) => r.id);
  const report: NameFieldsIndexReport = { files: 0, projects: 0 };
  for (const projectId of projectIds) {
    const tree = await FolderTree.load(db, projectId);
    const standards = await loadStandards(db, projectId);
    let done = 0;
    for (;;) {
      const batch = await db
        .select({ id: files.id, folderId: files.folderId, name: files.name })
        .from(files)
        .where(and(eq(files.projectId, projectId), isNull(files.nameFields)))
        .limit(batchSize);
      if (!batch.length) break;
      const rows = batch.map((f) => ({ id: f.id, f: nameFieldsOf(standardOf(tree, standards, f.folderId), f.name) }));
      await db.execute(sql`update files set name_fields = x.f
        from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, f jsonb)
        where files.id = x.id and files.name_fields is null`);
      done += batch.length;
      if (batch.length < batchSize) break;
    }
    report.files += done;
    if (done) report.projects++;
  }
  return report;
}

/** Job handler: payload { projectId? }. */
export async function runNameFieldsJob(db: Db, job: JobRow): Promise<void> {
  const projectId = typeof job.payload.projectId === "string" ? job.payload.projectId : null;
  await runNameFieldsIndex(db, { projectId });
}

/** Server start: existing files (before migration 0072) and anything left over get read in the bulk lane. */
export async function queueNameFieldsBackfillAtStart(db: Db, log: (line: string, err?: unknown) => void): Promise<void> {
  try {
    const [left] = await db.select({ id: files.id }).from(files).where(isNull(files.nameFields)).limit(1);
    if (left) await queueNameFieldsIndex(db, null);
  } catch (err) {
    log("name fields backfill could not be queued", err);
  }
}

// ---- Fields offered by the search panel ---------------------------------------------------------

/** Standards used in the project: the container standard and the folders' standards. */
async function standardsInUse(db: Db, projectId: string): Promise<NamingStandard[]> {
  const used = new Set<string>();
  const [settings] = await db
    .select({ id: projectCdeSettings.containerStandardId })
    .from(projectCdeSettings)
    .where(eq(projectCdeSettings.projectId, projectId));
  if (settings?.id) used.add(settings.id);
  const folderRows = await db
    .selectDistinct({ id: folders.namingStandardId })
    .from(folders)
    .where(and(eq(folders.projectId, projectId), isNull(folders.deletedAt), isNotNull(folders.namingStandardId)));
  for (const r of folderRows) if (r.id) used.add(r.id);
  if (!used.size) return [];
  const rows = await db
    .select({ definition: namingStandards.definition })
    .from(namingStandards)
    .where(and(eq(namingStandards.projectId, projectId), inArray(namingStandards.id, [...used])));
  return rows.map((r) => r.definition as NamingStandard);
}

/** Fields of the standards merged by name (first type wins; list codes united, first label wins). */
export function mergeNameFields(standards: NamingStandard[]): SearchNameFieldDto[] {
  const out = new Map<string, SearchNameFieldDto>();
  for (const std of standards)
    for (const f of standardNameFields(std)) {
      let field = out.get(f.name);
      if (!field) {
        field = { name: f.name, type: f.type, values: [] };
        out.set(f.name, field);
      }
      const offered = f.type === "list" ? f.values : f.type === "text" ? (f.suggestions ?? []) : [];
      for (const v of offered)
        if (v.code && !field.values.some((x) => x.code === v.code)) field.values.push({ code: v.code, ...(v.description ? { label: v.description } : {}) });
    }
  return [...out.values()];
}

export async function nameFieldRoutes(api: FastifyInstance, { db, jobs: queue }: AppDeps) {
  registerNameFieldsJob(queue, db);

  api.get<{ Params: { pid: string } }>("/projects/:pid/search/name-fields", async (req): Promise<SearchNameFieldsDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const fields = mergeNameFields(await standardsInUse(db, a.project.id));
    if (!fields.length) return { fields, pending: 0 };
    // Free values (text, number fields) come from names the caller can see: never from hidden files.
    const scope = folderScope(await FolderTree.load(db, a.project.id), a, {});
    const access: SQL[] = [
      ...(scope.view.length ? [inIds(files.folderId, scope.view)] : []),
      ...(scope.own.length ? [and(inIds(files.folderId, scope.own), eq(files.createdBy, a.user.id))!] : []),
    ];
    if (!access.length) return { fields, pending: 0 };
    const visible = and(eq(files.projectId, a.project.id), isNull(files.deletedAt), or(...access));
    const free = fields.filter((f) => f.type !== "list").map((f) => f.name);
    if (free.length) {
      const rows = await db.execute<{ key: string; value: string }>(sql`select distinct kv.key, kv.value
        from ${files}, jsonb_each_text(${files.nameFields}) as kv(key, value)
        where ${visible} and ${files.nameFields} is not null and kv.key = any(string_to_array(${free.join("\u001f")}, chr(31)))
        order by kv.value limit ${TEXT_VALUES_MAX * free.length}`);
      const list = (Array.isArray(rows) ? rows : (rows as { rows: { key: string; value: string }[] }).rows) as { key: string; value: string }[];
      for (const f of fields) {
        if (f.type === "list") continue;
        const known = new Set(f.values.map((v) => v.code));
        for (const r of list) if (r.key === f.name && !known.has(r.value) && f.values.length < TEXT_VALUES_MAX) f.values.push({ code: r.value });
        f.values.sort((x, y) => x.code.localeCompare(y.code, "tr"));
      }
    }
    const [pending] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(files)
      .where(and(visible, isNull(files.nameFields)));
    return { fields, pending: Number(pending?.n ?? 0) };
  });
}

function registerNameFieldsJob(queue: JobQueue, db: Db): void {
  queue.register(NAME_FIELDS_JOB, (job) => runNameFieldsJob(db, job), { retryable: true });
}
