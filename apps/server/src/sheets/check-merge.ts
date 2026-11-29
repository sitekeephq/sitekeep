/**
 * Sheets (#207 P2): the check after reading and the bulk PDF merge.
 *
 * - Check after reading: with the sheet setting `confirmAfterReading`, the pages read from a new
 *   drawing wait ("pending") until a person with edit right on the folder checks their numbers and
 *   names and confirms them; only then are they listed, added to sets and published.
 * - PDF merge: chosen sheets (PDF pages) become one PDF, made in the bulk job lane and stored through
 *   the storage interface; the requester downloads it from the merge's own URL.
 */
import { PDFDocument } from "pdf-lib";
import { requireClassAllows } from "../core/security/security-classes.js";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { SHEET_MERGE_MAX_PAGES, can, sheetKey, splitExtension, type PendingSheetGroupDto, type SheetMergeDto } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { FolderTree, isUuid, projectAccess, type ProjectAccess } from "../core/security/access.js";
import { audit } from "../core/platform/audit.js";
import { badRequest, forbidden, notFound } from "../core/platform/http.js";
import type { Db } from "../db/index.js";
import { drawingSheets, fileVersions, files, sheetMerges } from "../db/schema.js";
import type { Storage } from "../core/platform/storage.js";
import { msg } from "../i18n/index.js";
import { folderDisplayPath } from "../modules/documents/path.js";
import { canEditSheet, canSeeFile, loadSheets, toSheetDto } from "./service.js";

export const SHEET_MERGE_JOB = "sheet_merge";
/** Merges kept per user and project; older ones (and their files) are removed. */
const KEEP_MERGES = 10;

const confirmSchema = z
  .object({
    items: z
      .array(
        z.object({
          id: z.string().uuid(),
          number: z.string().trim().min(1).max(120).optional(),
          shortNumber: z.string().trim().max(40).nullable().optional(),
          title: z.string().trim().max(300).nullable().optional(),
        }),
      )
      .min(1)
      .max(2000),
  })
  .strict();

const mergeSchema = z
  .object({
    sheetIds: z.array(z.string().uuid()).min(1).max(SHEET_MERGE_MAX_PAGES),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

type MergeRow = typeof sheetMerges.$inferSelect;

function mergeDto(r: MergeRow): SheetMergeDto {
  return { id: r.id, status: r.status, name: r.name, pageCount: r.pages.length, error: r.error, createdAt: r.createdAt.toISOString() };
}

export async function sheetCheckMergeRoutes(api: FastifyInstance, deps: ResolvedDeps) {
  const { db, storage, jobs } = deps;
  jobs.register(SHEET_MERGE_JOB, async (job) => buildMerge(db, storage, String(job.payload.mergeId)), { lane: "bulk" });

  /** Pages waiting for the check after reading that the caller may check, grouped by version. */
  api.get<{ Params: { pid: string } }>("/projects/:pid/sheets/pending", async (req): Promise<{ groups: PendingSheetGroupDto[]; total: number }> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const tree = await FolderTree.load(db, a.project.id);
    const rows = (await loadSheets(db, a.project.id, { pending: true })).filter((r) => canSeeFile(tree, a, r.f));
    const groups = new Map<string, PendingSheetGroupDto>();
    for (const r of rows) {
      let g = groups.get(r.v.id);
      if (!g) {
        g = {
          versionId: r.v.id,
          fileId: r.f.id,
          fileName: r.f.name,
          version: r.v.version,
          folderPath: tree.byId.has(r.f.folderId) ? folderDisplayPath(tree, r.f.folderId) : "",
          canEdit: canEditSheet(tree, a, r.f),
          sheets: [],
        };
        groups.set(r.v.id, g);
      }
      g.sheets.push(toSheetDto(tree, r));
    }
    const list = [...groups.values()];
    for (const g of list) g.sheets.sort((x, y) => x.page - y.page);
    list.sort((x, y) => x.fileName.localeCompare(y.fileName, "tr"));
    return { groups: list, total: rows.length };
  });

  /** Confirms checked pages (with corrected numbers and names): they join the lists. */
  api.post<{ Params: { pid: string } }>("/projects/:pid/sheets/confirm", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const tree = await FolderTree.load(db, a.project.id);
    const body = confirmSchema.parse(req.body ?? {});
    const rows = await loadSheets(db, a.project.id, { ids: body.items.map((i) => i.id) });
    const byId = new Map(rows.map((r) => [r.s.id, r]));
    for (const it of body.items) {
      const r = byId.get(it.id);
      if (!r || !canSeeFile(tree, a, r.f)) throw notFound(msg("sheets:entities.sheet"));
      if (!canEditSheet(tree, a, r.f)) throw forbidden(msg("sheets:errors.editDenied"));
    }
    const now = new Date();
    const changed: { id: string; number: string; before: string; title: string | null }[] = [];
    await db.transaction(async (tx) => {
      for (const it of body.items) {
        const r = byId.get(it.id)!;
        const edits = it.number !== undefined && it.number !== r.s.number || (it.title !== undefined && (it.title || null) !== r.s.title) || (it.shortNumber !== undefined && (it.shortNumber || null) !== r.s.shortNumber);
        await tx
          .update(drawingSheets)
          .set({
            pending: false,
            updatedAt: now,
            ...(it.number !== undefined && it.number !== r.s.number ? { number: it.number, numberKey: sheetKey(it.number), numberSource: "manual" as const } : {}),
            ...(it.title !== undefined ? { title: it.title || null } : {}),
            ...(it.shortNumber !== undefined ? { shortNumber: it.shortNumber || null } : {}),
            // A corrected page keeps its values when the drawing is read again.
            ...(edits ? { edited: true, editedBy: a.user.id, editedAt: now } : {}),
          })
          .where(eq(drawingSheets.id, r.s.id));
        if (edits) changed.push({ id: r.s.id, number: it.number ?? r.s.number, before: r.s.number, title: it.title ?? r.s.title });
      }
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "sheet.confirmed",
      targetType: "project",
      targetId: a.project.id,
      details: { count: body.items.length, changed: changed.slice(0, 500), files: [...new Set(rows.map((r) => r.f.name))].slice(0, 100) },
    });
    return { confirmed: body.items.length, changed: changed.length };
  });

  /** Starts a merge of the chosen sheets (PDF pages, in the given order) into one PDF. */
  api.post<{ Params: { pid: string } }>("/projects/:pid/sheets/merge", async (req): Promise<SheetMergeDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const tree = await FolderTree.load(db, a.project.id);
    const body = mergeSchema.parse(req.body ?? {});
    const ids = [...new Set(body.sheetIds)];
    const rows = await loadSheets(db, a.project.id, { ids, pending: false });
    const byId = new Map(rows.map((r) => [r.s.id, r]));
    const pages: { versionId: string; page: number }[] = [];
    for (const id of ids) {
      const r = byId.get(id);
      if (!r || !canSeeFile(tree, a, r.f)) throw notFound(msg("sheets:entities.sheet"));
      if (!can(tree.permission(a.principal, r.f.folderId).level, "download")) throw forbidden(msg("sheets:errors.downloadDenied"));
      requireClassAllows(tree, a, r.f, "restrictDownload");
      if (splitExtension(r.f.name).extension.toLowerCase() !== "pdf") throw badRequest(msg("sheets:errors.mergePdfOnly", { name: r.f.name }));
      pages.push({ versionId: r.v.id, page: r.s.page });
    }
    const name = sanitizeName(body.name ?? `${a.project.code}-${new Date().toISOString().slice(0, 10)}`);
    const [row] = await db.insert(sheetMerges).values({ projectId: a.project.id, userId: a.user.id, name, pages }).returning();
    await jobs.enqueue(SHEET_MERGE_JOB, { mergeId: row!.id });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "sheet.merge_requested",
      targetType: "project",
      targetId: a.project.id,
      details: { mergeId: row!.id, name, pages: pages.length },
    });
    await pruneMerges(db, storage, a);
    return mergeDto(row!);
  });

  api.get<{ Params: { pid: string; mid: string } }>("/projects/:pid/sheets/merges/:mid", async (req): Promise<SheetMergeDto> => {
    const { row } = await loadMerge(db, req.params.pid, req.params.mid, req.user!);
    return mergeDto(row);
  });

  api.get<{ Params: { pid: string; mid: string } }>("/projects/:pid/sheets/merges/:mid/download", async (req, reply: FastifyReply) => {
    const { a, row } = await loadMerge(db, req.params.pid, req.params.mid, req.user!);
    if (row.status !== "ready" || !row.storageKey) throw notFound(msg("sheets:entities.merge"));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "sheet.merge_downloaded",
      targetType: "project",
      targetId: a.project.id,
      details: { mergeId: row.id, name: row.name, pages: row.pages.length },
    });
    const size = await storage.size(row.storageKey);
    const file = `${row.name}.pdf`;
    const ascii = file.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    reply.header("Content-Type", "application/pdf");
    reply.header("Content-Length", String(size));
    reply.header("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`);
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(storage.get(row.storageKey));
  });
}

function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/\.pdf$/i, "").trim().slice(0, 120) || "paftalar";
}

async function loadMerge(db: Db, pid: string, mid: string, user: Parameters<typeof projectAccess>[2]) {
  const a = await projectAccess(db, pid, user);
  if (!isUuid(mid)) throw notFound(msg("sheets:entities.merge"));
  const [row] = await db
    .select()
    .from(sheetMerges)
    .where(and(eq(sheetMerges.id, mid), eq(sheetMerges.projectId, a.project.id), eq(sheetMerges.userId, a.user.id)));
  if (!row) throw notFound(msg("sheets:entities.merge"));
  return { a, row };
}

/** Keeps the newest merges of the user in the project; removes the rest with their files. */
async function pruneMerges(db: Db, storage: Storage, a: ProjectAccess): Promise<void> {
  const rows = await db
    .select({ id: sheetMerges.id, key: sheetMerges.storageKey })
    .from(sheetMerges)
    .where(and(eq(sheetMerges.projectId, a.project.id), eq(sheetMerges.userId, a.user.id)))
    .orderBy(desc(sheetMerges.createdAt));
  const old = rows.slice(KEEP_MERGES);
  if (!old.length) return;
  for (const r of old) if (r.key) await storage.remove(r.key).catch(() => undefined);
  await db.delete(sheetMerges).where(inArray(sheetMerges.id, old.map((r) => r.id)));
}

/** Job: copies the pages into one PDF (pdf-lib), version by version, and stores it. */
export async function buildMerge(db: Db, storage: Storage, mergeId: string): Promise<void> {
  const [row] = await db.select().from(sheetMerges).where(eq(sheetMerges.id, mergeId));
  if (!row || row.status === "ready") return;
  await db.update(sheetMerges).set({ status: "processing", updatedAt: new Date() }).where(eq(sheetMerges.id, row.id));
  try {
    const versionIds = [...new Set(row.pages.map((p) => p.versionId))];
    const versions = await db
      .select({ id: fileVersions.id, key: fileVersions.storageKey })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(inArray(fileVersions.id, versionIds));
    const keyOf = new Map(versions.map((v) => [v.id, v.key]));
    const out = await PDFDocument.create();
    const docs = new Map<string, PDFDocument>();
    for (const p of row.pages) {
      const key = keyOf.get(p.versionId);
      if (!key) throw new Error("a drawing of the merge was removed");
      let src = docs.get(p.versionId);
      if (!src) {
        src = await PDFDocument.load(await readAll(storage, key), { ignoreEncryption: true, updateMetadata: false });
        docs.set(p.versionId, src);
      }
      if (p.page < 1 || p.page > src.getPageCount()) continue;
      const [copied] = await out.copyPages(src, [p.page - 1]);
      out.addPage(copied!);
    }
    if (!out.getPageCount()) throw new Error("no page could be copied");
    out.setTitle(row.name);
    const stored = await storage.putBytes(await out.save(), `projects/${row.projectId}/exports`);
    await db.update(sheetMerges).set({ status: "ready", storageKey: stored.key, error: null, updatedAt: new Date() }).where(eq(sheetMerges.id, row.id));
  } catch (err) {
    await db
      .update(sheetMerges)
      .set({ status: "failed", error: (err instanceof Error ? err.message : String(err)).slice(0, 500), updatedAt: new Date() })
      .where(eq(sheetMerges.id, row.id));
  }
}

async function readAll(storage: Storage, key: string): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of storage.get(key)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
