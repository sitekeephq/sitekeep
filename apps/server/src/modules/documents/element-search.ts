/**
 * Search in IFC properties (#191 B10, docs/features/DOCUMENT_SEARCH.md#ifc-properties): model
 * elements whose property equals / contains a value, in the element indexes of the current versions
 * of the model files the caller can see (the file search's folder permissions, in SQL).
 *
 * Only indexes that exist are read: a model without an index (or with an index made before
 * properties were kept) is listed as skipped, and nothing is queued: search never starts indexing.
 */
import { inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  ELEMENT_SEARCH_LIMIT,
  ELEMENT_SEARCH_MAX,
  parseElementPropertyQuery,
  type ElementPropertyHitDto,
  type ElementPropertyQuery,
  type ElementPropertySearchDto,
  type ElementSearchOp,
} from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import type { Db } from "../../db/index.js";
import type { Storage } from "../../core/platform/storage.js";
import { versionIndexes } from "../../db/schema.js";
import { projectAccess, type ProjectAccess } from "../../core/security/access.js";
import { badRequest } from "../../core/platform/http.js";
import { msg } from "../../i18n/index.js";
import { indexForVersionId } from "../../model/service.js";
import { builtinField, compactFold } from "../../model/model-index.js";
import { fieldValue, looseEquals, matchCandidates, versionCandidates } from "../../model/query.js";
import { isModelFile, modelFormatExtensions } from "../../files/model-formats.js";
import { runDocSearch } from "./search.js";

/** Model files searched (newest first). */
const MAX_MODELS = 50;

function valueMatches(actual: string | number | boolean, op: ElementSearchOp, wanted: string): boolean {
  return op === "=" ? looseEquals(actual, wanted) : compactFold(String(actual)).includes(compactFold(wanted));
}

/** Runs a property search (also used by Ctrl+K and the MCP tool). Throws 400 for an empty query. */
export async function runElementPropertySearch(
  db: Db,
  storage: Storage,
  a: ProjectAccess,
  query: ElementPropertyQuery,
  opts: { limit?: number } = {},
): Promise<ElementPropertySearchDto> {
  const property = query.property.trim();
  const value = query.value.trim();
  if (!property || !value || property.length > 120 || value.length > 200) throw badRequest(msg("documents:errors.elementSearchQuery"));
  const q: ElementPropertyQuery = { property, op: query.op, value };
  const limit = Math.min(Math.max(opts.limit ?? ELEMENT_SEARCH_LIMIT, 1), ELEMENT_SEARCH_MAX);
  const out: ElementPropertySearchDto = { query: q, results: [], total: 0, truncated: false, models: 0, skipped: [] };

  // Model files the caller can see (folder permissions of the file search), current versions.
  const ext = ["ifc", ...modelFormatExtensions()];
  const files = (await runDocSearch(db, a, { ext, content: false, sort: "date", dir: "desc", limit: MAX_MODELS })).results.filter((f) => isModelFile(f.name));
  if (!files.length) return out;
  const indexed = new Set(
    (await db.select({ id: versionIndexes.versionId }).from(versionIndexes).where(inArray(versionIndexes.versionId, files.map((f) => f.latest.id)))).map((r) => r.id),
  );
  const builtin = builtinField(property);
  for (const f of files) {
    const skip = (reason: "pending" | "old") => out.skipped.push({ fileId: f.id, fileName: f.name, versionId: f.latest.id, reason });
    if (!indexed.has(f.latest.id)) {
      skip("pending");
      continue;
    }
    const index = await indexForVersionId(db, storage, f.latest.id).catch(() => null);
    if (!index) {
      skip("pending");
      continue;
    }
    if (!index.detailed && !builtin) {
      skip("old");
      continue;
    }
    out.models++;
    const matched = matchCandidates(versionCandidates(index, { versionId: f.latest.id }), { filters: [{ field: property, op: q.op, value }] }, {});
    out.total += matched.length;
    const keys = builtin ? [] : index.resolveKeys(property).keys;
    for (const m of matched) {
      if (out.results.length >= limit) break;
      // The key that matched (a property name can be in several sets) and its value.
      let key = builtin ? property : "";
      let shown: string | number | boolean | null = null;
      for (let i = 0; i + 1 < m.el.kv.length && !builtin; i += 2) {
        if (!keys.includes(m.el.kv[i]!)) continue;
        const v = index.val(m.el.kv[i + 1]!);
        if (v !== null && valueMatches(v, q.op, value)) {
          key = index.key(m.el.kv[i]!);
          shown = v;
          break;
        }
      }
      shown ??= fieldValue(property, m);
      const hit: ElementPropertyHitDto = {
        guid: m.el.guid,
        name: m.el.name,
        cls: m.el.cls,
        storey: m.el.storey,
        property: key || property,
        value: shown ?? value,
        fileId: f.id,
        fileName: f.name,
        folderPath: f.folderPath,
        versionId: f.latest.id,
        version: f.currentVersion,
      };
      out.results.push(hit);
    }
  }
  out.truncated = out.total > out.results.length;
  return out;
}

export async function elementSearchRoutes(api: FastifyInstance, { db, storage }: AppDeps) {
  /**
   * `GET /projects/:pid/search/elements?property=Pset_DoorCommon.FireRating&op=%3D&value=EI60` or
   * `?q=FireRating ~ EI` (the text form); `limit` ≤ 500.
   */
  api.get<{ Params: { pid: string }; Querystring: Record<string, string | undefined> }>(
    "/projects/:pid/search/elements",
    async (req): Promise<ElementPropertySearchDto> => {
      const a = await projectAccess(db, req.params.pid, req.user!);
      const { q, property, value, op, limit } = req.query;
      const query: ElementPropertyQuery | null = q?.trim()
        ? parseElementPropertyQuery(q)
        : property?.trim() && value?.trim()
          ? { property, value, op: op === "contains" || op === "~" ? "contains" : "=" }
          : null;
      if (!query) throw badRequest(msg("documents:errors.elementSearchQuery"));
      return runElementPropertySearch(db, storage, a, query, { limit: Number(limit) || undefined });
    },
  );
}
