/**
 * Project search (Ctrl+K, #207): file codes and names, issue and work numbers and titles, and model
 * elements, grouped by type. It reuses the file search service (runDocSearch, folder permissions in
 * SQL, #191) and the works visibility rules (canSeeWork, participants); nothing the caller cannot
 * read is returned, counted or looked up. Model elements are read only from the current versions of
 * the few newest model files the caller can see.
 */
import { and, desc, eq, ilike, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  canSeeWork,
  parseElementPropertyQuery,
  PROJECT_SEARCH_GROUP_LIMIT,
  PROJECT_SEARCH_MIN,
  type ProjectSearchDto,
  type ProjectSearchElementHit,
} from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import type { Db } from "../../db/index.js";
import type { Storage } from "../../core/platform/storage.js";
import { issues, works, workTypes } from "../../db/schema.js";
import { projectAccess, type ProjectAccess } from "../../core/security/access.js";
import { projectModules } from "../../projects/modules.js";
import { badRequest } from "../../core/platform/http.js";
import { msg } from "../../i18n/index.js";
import { participantWorkIds } from "../../works/participants.js";
import { viewerOf } from "../../works/work-core.js";
import { indexForVersionId } from "../../model/service.js";
import { compactFold } from "../../model/model-index.js";
import { runDocSearch } from "./search.js";
import { runElementPropertySearch } from "./element-search.js";

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
/** Model files whose elements are searched (newest first) and elements scanned per model. */
const MODEL_FILES = 4;
const SCAN_LIMIT = 200_000;

export async function runProjectSearch(db: Db, storage: Storage, a: ProjectAccess, raw: string): Promise<ProjectSearchDto> {
  const q = raw.trim();
  const out: ProjectSearchDto = { query: q, files: [], issues: [], works: [], elements: [] };
  if (q.length < PROJECT_SEARCH_MIN) return out;
  if (q.length > 200) throw badRequest(msg("documents:errors.searchTooLong"));
  const limit = PROJECT_SEARCH_GROUP_LIMIT;
  const modules = projectModules(a.project);
  const pattern = `%${likeEscape(q)}%`;

  // Files: names and codes only (no content), folder permissions applied by the file search itself.
  try {
    const found = await runDocSearch(db, a, { q, content: false, limit });
    out.files = found.results.map((f) => ({ id: f.id, name: f.name, documentCode: f.documentCode ?? null, folderPath: f.folderPath, versionId: f.latest.id }));
  } catch {
    // A query the file search language cannot read (unbalanced quote or bracket) finds no files.
  }

  if (modules.issues) {
    const number = /^#?(\d{1,9})$/.exec(q);
    const rows = await db
      .select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status })
      .from(issues)
      .where(and(eq(issues.projectId, a.project.id), or(ilike(issues.title, pattern), number ? eq(issues.number, Number(number[1])) : undefined)))
      .orderBy(desc(issues.number))
      .limit(limit);
    out.issues = rows;
  }

  // Works: only those the caller may see (their company's, addressed to it, or as a workflow participant).
  const candidates = await db
    .select({ w: works, typeName: workTypes.name })
    .from(works)
    .innerJoin(workTypes, eq(workTypes.id, works.typeId))
    .where(and(eq(works.projectId, a.project.id), or(ilike(works.number, pattern), ilike(works.title, pattern))))
    .orderBy(desc(works.createdAt))
    .limit(60);
  const viewer = viewerOf(a);
  const hidden = candidates.filter((c) => !canSeeWork(c.w, viewer)).map((c) => c.w.id);
  const extra = hidden.length ? await participantWorkIds(db, a, hidden) : new Set<string>();
  out.works = candidates
    .filter((c) => canSeeWork(c.w, viewer) || extra.has(c.w.id))
    .slice(0, limit)
    .map((c) => ({ id: c.w.id, number: c.w.number, title: c.w.title, status: c.w.status, typeName: c.typeName }));

  // A property query ("Pset_DoorCommon.FireRating = EI60", "FireRating ~ EI"): elements by property
  // value in every visible indexed model (#191 B10), instead of names and tags.
  const property = parseElementPropertyQuery(q);
  if (property) {
    const found = await runElementPropertySearch(db, storage, a, property, { limit }).catch(() => null);
    out.elements = (found?.results ?? []).map((e) => ({
      guid: e.guid,
      name: e.name,
      cls: e.cls,
      storey: e.storey,
      fileName: e.fileName,
      versionId: e.versionId,
      property: e.property,
      value: e.value,
    }));
    return out;
  }

  // Model elements: Name, Tag or GlobalId in the current versions of the newest visible IFC files.
  const models = await runDocSearch(db, a, { ext: ["ifc"], content: false, limit: MODEL_FILES }).catch(() => null);
  const needle = compactFold(q);
  for (const f of models?.results ?? []) {
    if (out.elements.length >= limit) break;
    const index = await indexForVersionId(db, storage, f.latest.id).catch(() => null);
    if (!index || !index.detailed) continue;
    let scanned = 0;
    for (const guid of index.guids) {
      if (++scanned > SCAN_LIMIT || out.elements.length >= limit) break;
      const el = index.element(guid);
      if (!el) continue;
      let hit = guid.toLowerCase() === q.toLowerCase() || (!!el.name && compactFold(el.name).includes(needle));
      if (!hit) {
        for (const [k, v] of index.props(el)) {
          if (/(^|\.)tag$/i.test(k) && compactFold(String(v)).includes(needle)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        const h: ProjectSearchElementHit = { guid, name: el.name, cls: el.cls, storey: el.storey, fileName: f.name, versionId: f.latest.id };
        out.elements.push(h);
      }
    }
  }
  return out;
}

export async function projectSearchRoutes(api: FastifyInstance, { db, storage }: AppDeps) {
  api.get<{ Params: { pid: string }; Querystring: { q?: string } }>("/projects/:pid/search/all", async (req): Promise<ProjectSearchDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    return runProjectSearch(db, storage, a, typeof req.query.q === "string" ? req.query.q : "");
  });
}
