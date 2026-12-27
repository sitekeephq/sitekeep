/**
 * File thumbnails of models and drawings (docs/features/VIEWERS.md#file-thumbnails): one small picture per
 * version, for the file cards (share dialog, file drawer). PDFs, office files and images need none (the
 * browser draws their first page / the image); sheets have their own ("thumbs", sheets/thumbnails.ts).
 *
 * Stored with the previews (version_previews, kind "thumb", one WebP object), so purging the file removes
 * it. Made in the bulk job lane by thumb-worker.ts, never as part of a conversion:
 * - a model: after its conversion succeeded (the element index listener), from its IFC;
 * - a drawing: after its 2D scene was built, from the scene.
 * Older versions get theirs lazily, the first time a card asks (GET …/thumbnail), and from a start-up
 * backfill of current versions in the background tier (drawings all, models a limited number per start).
 * A thumbnail that fails is not retried on its own; the card keeps the file type tag.
 *
 * The page behind an external link (POST /public/shares/thumbnail, docs/features/DOCUMENT_SHARING.md) also
 * shows PDFs, office files and images small, and there the browser may not get the file itself: their picture
 * is drawn here too, lazily (the first time the page asks; never backfilled), from the PDF's first page (an
 * office file's PDF once the converter made it) or the image scaled down.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { and, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import { fileThumbnailKind, shareThumbnailKind, shareViewKind, splitExtension, type PreviewMeta, type PreviewStatus } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { fileVersions, files, jobs as jobsTable, versionPreviews } from "../db/schema.js";
import type { JobQueue } from "../jobs/queue.js";
import type { Storage } from "../core/platform/storage.js";
import { wasmDir } from "../jobs/queue.js";
import { availableMemoryMb } from "../jobs/conversion-capacity.js";
import { queuePreview, sceneWanted } from "./service.js";
import type { DrawingThumbInput, ImageThumbInput, ModelThumbInput, PageThumbInput, ThumbResult } from "./thumb-worker.js";

export const FILE_THUMB_JOB = "file_thumbnail";
export const FILE_THUMB_KIND = "thumb";
export const FILE_THUMB_TYPE = "image/webp";

/**
 * Models whose IFC is larger than this get no picture (env CDE_MODEL_THUMB_MAX_MB, 0 = none at all). Measured:
 * a 310 MB IFC (Snowdon Towers, architectural) in 5.5 s and 1.3 GB peak memory on one core.
 */
export function modelThumbMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const mb = Number(env.CDE_MODEL_THUMB_MAX_MB ?? 500);
  return (Number.isFinite(mb) && mb >= 0 ? mb : 500) * 1024 * 1024;
}
/** Memory a model's picture needs, MB (web-ifc's model plus the meshes kept; about 1.3 GB for 310 MB). */
export function modelThumbNeedMb(bytes: number): number {
  return Math.ceil(512 + (3 * bytes) / (1024 * 1024));
}
/** Model versions queued per start by the backfill (env CDE_MODEL_THUMB_BACKFILL, 0 = lazily only). */
function modelBackfillLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CDE_MODEL_THUMB_BACKFILL ?? 200);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 200;
}
const MODEL_TIMEOUT_MS = 15 * 60_000;
const DRAWING_TIMEOUT_MS = 5 * 60_000;
const PAGE_TIMEOUT_MS = 2 * 60_000;
/** PDFs (pdf.js reads the whole file) and images larger than this get no picture. */
export const PAGE_THUMB_MAX_BYTES = 200 * 1024 * 1024;
export const IMAGE_THUMB_MAX_BYTES = 40 * 1024 * 1024;
/** Too little free memory for a model now: tried again later, this many times. */
const MEMORY_DEFERRALS = 6;
const DEFER_MS = 10 * 60_000;
const MIN_FREE_MB = 1024;

/** What a file's thumbnail is drawn from; null when it has none of its own (file cards: models and drawings). */
export const fileThumbSource = fileThumbnailKind;

type Row = typeof versionPreviews.$inferSelect;

async function rowOf(db: Db, versionId: string): Promise<Row | undefined> {
  const [row] = await db
    .select()
    .from(versionPreviews)
    .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, FILE_THUMB_KIND)));
  return row;
}

async function setRow(db: Db, versionId: string, set: { status: PreviewStatus; storageKey?: string | null; error?: string | null; meta?: PreviewMeta; attempts?: number }) {
  const v = { ...set, updatedAt: new Date() };
  await db
    .insert(versionPreviews)
    .values({ versionId, kind: FILE_THUMB_KIND, ...v })
    .onConflictDoUpdate({ target: [versionPreviews.versionId, versionPreviews.kind], set: v });
}

/**
 * Queues the thumbnail of a version unless it is on its way or (without `force`) already made or tried.
 * `background`: the lowest tier of the bulk lane (backfill).
 */
export async function queueFileThumbnail(db: Db, jobs: JobQueue, versionId: string, opts: { force?: boolean; background?: boolean } = {}): Promise<boolean> {
  const row = await rowOf(db, versionId);
  if (row && (row.status === "pending" || row.status === "processing")) return false;
  if (row && !opts.force) return false;
  await setRow(db, versionId, { status: "pending", error: null });
  await jobs.enqueue(FILE_THUMB_JOB, { versionId, ...(opts.background && { background: true }) });
  return true;
}

export interface FileThumbDeps {
  db: Db;
  storage: Storage;
  jobs: JobQueue;
  log?: (msg: string, extra?: unknown) => void;
  /** Tests: free memory in MB. */
  freeMemoryMb?: () => Promise<number>;
}

function workerPath(): string {
  const here = fileURLToPath(import.meta.url);
  return path.join(path.dirname(here), `thumb-worker${path.extname(here)}`);
}

export function runThumbWorker(data: ModelThumbInput | DrawingThumbInput | PageThumbInput | ImageThumbInput, timeoutMs: number, heapMb = 2048): Promise<ThumbResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath(), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: heapMb } });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("thumbnail timed out"))), timeoutMs);
    worker.on("message", (m: { type: string; result?: ThumbResult; message?: string }) => {
      if (m.type === "done") finish(() => resolve(m.result!));
      else if (m.type === "error") finish(() => reject(new Error(m.message)));
    });
    worker.on("error", (err) => finish(() => reject(err)));
    worker.on("exit", (code) => finish(() => reject(new Error(`thumbnail worker stopped (${code})`))));
  });
}

/** Job: makes one version's thumbnail. Nothing to draw from (deleted, not converted …): the row goes. */
export async function buildFileThumbnail(deps: FileThumbDeps, versionId: string, deferrals = 0): Promise<void> {
  const { db, storage } = deps;
  const [row] = await db
    .select({ v: fileVersions, f: files })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(eq(fileVersions.id, versionId));
  const prev = await rowOf(db, versionId);
  const drop = async () => {
    await db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, FILE_THUMB_KIND)));
    if (prev?.storageKey) await storage.remove(prev.storageKey).catch(() => undefined);
  };
  // Any kind an external link shows small; models and drawings are also queued for file cards and the backfill.
  const source = row ? shareThumbnailKind(row.f.name) : null;
  if (!row || row.f.deletedAt || !source) return drop();

  // What to draw from.
  let input: { keys: { key: string; modelSpace: boolean }[]; size: number } | null = null;
  if (source === "page" || source === "image") {
    let key = row.v.storageKey;
    if (shareViewKind(row.f.name) === "office") {
      const [pdf] = await db
        .select()
        .from(versionPreviews)
        .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "pdf")));
      if (pdf?.status !== "ready" || !pdf.storageKey) return drop();
      key = pdf.storageKey;
    }
    if (!(await storage.exists(key).catch(() => false))) {
      await setRow(db, versionId, { status: "unavailable", error: "file missing from the storage" });
      return;
    }
    const size = key === row.v.storageKey ? row.v.size : await storage.size(key);
    const max = source === "page" ? PAGE_THUMB_MAX_BYTES : IMAGE_THUMB_MAX_BYTES;
    if (size > max) {
      await setRow(db, versionId, { status: "unavailable", error: `larger than ${Math.round(max / 1048576)} MB` });
      return;
    }
    input = { keys: [{ key, modelSpace: false }], size };
  } else if (source === "model") {
    if (row.v.derivativeStatus !== "ready") return drop();
    const ext = splitExtension(row.f.name).extension.toLowerCase();
    const key = ext === "ifc" ? row.v.storageKey : row.v.ifcKey;
    if (!key || !(await storage.exists(key).catch(() => false))) {
      await setRow(db, versionId, { status: "unavailable", error: "no IFC kept for this model" });
      return;
    }
    const size = key === row.v.storageKey ? row.v.size : await storage.size(key);
    if (size > modelThumbMaxBytes()) {
      await setRow(db, versionId, { status: "unavailable", error: `IFC larger than ${Math.round(modelThumbMaxBytes() / 1048576)} MB` });
      return;
    }
    // Never squeezes a conversion or the web server: with too little memory it waits.
    // Linux MemAvailable (the server); elsewhere (a developer's machine) free memory says little.
    const free = await (deps.freeMemoryMb ?? (process.platform === "linux" ? availableMemoryMb : async () => Infinity))();
    if (free < MIN_FREE_MB + modelThumbNeedMb(size)) {
      if (deferrals < MEMORY_DEFERRALS) {
        await setRow(db, versionId, { status: "pending", error: null });
        await deps.jobs.enqueue(FILE_THUMB_JOB, { versionId, background: true, deferrals: deferrals + 1 }, { runAfter: new Date(Date.now() + DEFER_MS) });
      } else await setRow(db, versionId, { status: "unavailable", error: "not enough free memory" });
      return;
    }
    input = { keys: [{ key, modelSpace: false }], size };
  } else {
    const [scene] = await db
      .select()
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "scene")));
    if (!scene || scene.status !== "ready" || !scene.storageKey) return drop();
    const keys = [...(scene.meta.sceneModelKey ? [{ key: scene.meta.sceneModelKey, modelSpace: true }] : []), { key: scene.storageKey, modelSpace: false }];
    input = { keys, size: 0 };
  }

  await setRow(db, versionId, { status: "processing", error: null, attempts: (prev?.attempts ?? 0) + 1 });
  const started = Date.now();
  const copies: { path: string; release(): Promise<void>; modelSpace: boolean }[] = [];
  try {
    for (const k of input.keys) copies.push({ ...(await storage.acquireLocal(k.key)), modelSpace: k.modelSpace });
    const result =
      source === "model"
        ? await runThumbWorker({ task: "model", ifcPath: copies[0]!.path, wasmDir: wasmDir(), nice: 15 }, MODEL_TIMEOUT_MS, Math.min(8192, 2048 + Math.ceil(input.size / 1048576) * 4))
        : source === "drawing"
          ? await runThumbWorker({ task: "drawing", scenes: copies.map((c) => ({ path: c.path, modelSpace: c.modelSpace })) }, DRAWING_TIMEOUT_MS)
          : source === "page"
            ? await runThumbWorker({ task: "page", pdfPath: copies[0]!.path }, PAGE_TIMEOUT_MS)
            : await runThumbWorker({ task: "image", imagePath: copies[0]!.path }, PAGE_TIMEOUT_MS);
    const stored = await storage.putBytes(result.image, `projects/${row.f.projectId}/previews`);
    const meta: PreviewMeta = {
      fileThumb: {
        source,
        width: result.width,
        height: result.height,
        bytes: result.image.byteLength,
        ms: Date.now() - started,
        drawn: result.drawn,
        ...(result.skipped && { skipped: result.skipped }),
        ...(result.modelSpace && { modelSpace: true }),
      },
    };
    await setRow(db, versionId, { status: "ready", storageKey: stored.key, error: null, meta });
    if (prev?.storageKey && prev.storageKey !== stored.key) await storage.remove(prev.storageKey).catch(() => undefined);
    deps.log?.(`thumbnail of ${source} ${versionId}: ${result.image.byteLength} B in ${Date.now() - started} ms`);
  } catch (err) {
    // Nothing else depends on it: recorded, not thrown (the job is done; the card keeps the type tag).
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
    await setRow(db, versionId, { status: "failed", error: message });
    deps.log?.(`thumbnail of ${versionId} failed`, message);
  } finally {
    for (const c of copies) await c.release().catch(() => undefined);
  }
}

/**
 * Lazily, when a card asks for a thumbnail that was never made: queued when there is something to draw
 * from. A drawing whose scene is missing gets its scene queued (the viewer would build it when opened; the
 * thumbnail follows it). Returns the status to answer with.
 */
export async function ensureFileThumbnail(
  db: Db,
  jobs: JobQueue,
  version: typeof fileVersions.$inferSelect,
  fileName: string,
  opts: { documents?: boolean } = {},
): Promise<PreviewStatus | null> {
  const row = await rowOf(db, version.id);
  if (row) return row.status;
  // documents: also PDFs, office files and images (the page behind an external link).
  const source = opts.documents ? shareThumbnailKind(fileName) : fileThumbSource(fileName);
  if (source === "image") {
    await queueFileThumbnail(db, jobs, version.id);
    return "pending";
  }
  if (source === "page") {
    // An office file: drawn from its PDF once the converter made it (asking for the PDF is the caller's).
    if (shareViewKind(fileName) === "office") {
      const [pdf] = await db
        .select({ status: versionPreviews.status })
        .from(versionPreviews)
        .where(and(eq(versionPreviews.versionId, version.id), eq(versionPreviews.kind, "pdf")));
      if (pdf?.status === "pending" || pdf?.status === "processing") return "pending";
      if (pdf?.status !== "ready") return null;
    }
    await queueFileThumbnail(db, jobs, version.id);
    return "pending";
  }
  if (source === "model") {
    if (version.derivativeStatus === "pending" || version.derivativeStatus === "processing") return "pending";
    if (version.derivativeStatus !== "ready") return null;
    await queueFileThumbnail(db, jobs, version.id);
    return "pending";
  }
  if (source === "drawing") {
    const previews = await db.select().from(versionPreviews).where(eq(versionPreviews.versionId, version.id));
    const scene = previews.find((p) => p.kind === "scene");
    const dxf = previews.find((p) => p.kind === "dxf");
    if (scene?.status === "ready") {
      await queueFileThumbnail(db, jobs, version.id);
      return "pending";
    }
    if (scene?.status === "pending" || scene?.status === "processing" || dxf?.status === "pending" || dxf?.status === "processing") return "pending";
    if (dxf?.status === "ready" && !scene && sceneWanted(dxf.meta)) {
      await queuePreview(db, jobs, version.id, "scene");
      return "pending";
    }
    return null;
  }
  return null;
}

/**
 * Moves a queued background thumbnail job of the version to the upload tier (drops payload.background),
 * so a card someone opened does not wait behind the whole start-up backfill. Jobs deferred for memory
 * keep their runAfter. Returns whether a job was moved.
 */
export async function promoteQueuedThumbnail(db: Db, versionId: string): Promise<boolean> {
  const moved = await db
    .update(jobsTable)
    .set({ payload: sql`${jobsTable.payload} - 'background'` })
    .where(
      and(
        eq(jobsTable.kind, FILE_THUMB_JOB),
        eq(jobsTable.status, "queued"),
        sql`${jobsTable.payload}->>'versionId' = ${versionId}`,
        sql`coalesce((${jobsTable.payload}->>'background')::boolean, false)`,
      ),
    )
    .returning({ id: jobsTable.id });
  return moved.length > 0;
}

/** The stored thumbnail of a version, or null. */
export async function fileThumbnailOf(db: Db, versionId: string): Promise<{ key: string; status: PreviewStatus } | { key: null; status: PreviewStatus } | null> {
  const row = await rowOf(db, versionId);
  if (!row) return null;
  return row.status === "ready" && row.storageKey ? { key: row.storageKey, status: row.status } : { key: null, status: row.status };
}

/**
 * Start-up backfill, background tier: current versions of drawings with a 2D scene (cheap: the scene is
 * drawn), then current converted models, newest first and at most CDE_MODEL_THUMB_BACKFILL per start (each
 * reads the IFC once more). Versions with a thumbnail row of any status are left alone.
 */
export async function queueFileThumbnailBackfill(db: Db, jobs: JobQueue, opts: { drawings?: number; models?: number } = {}): Promise<{ drawings: number; models: number }> {
  const noThumb = (versionId: typeof fileVersions.id) =>
    notExists(
      db
        .select({ one: sql`1` })
        .from(versionPreviews)
        .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, FILE_THUMB_KIND))),
    );
  const current = and(isNull(files.deletedAt), eq(fileVersions.version, files.currentVersion));
  const drawings = await db
    .select({ id: fileVersions.id })
    .from(versionPreviews)
    .innerJoin(fileVersions, eq(fileVersions.id, versionPreviews.versionId))
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(and(eq(versionPreviews.kind, "scene"), eq(versionPreviews.status, "ready"), current, noThumb(fileVersions.id)))
    .orderBy(desc(fileVersions.uploadedAt))
    .limit(opts.drawings ?? 20_000);
  let d = 0;
  for (const r of drawings) if (await queueFileThumbnail(db, jobs, r.id, { background: true })) d++;
  let m = 0;
  const limit = opts.models ?? modelBackfillLimit();
  if (limit > 0 && modelThumbMaxBytes() > 0) {
    const models = await db
      .select({ id: fileVersions.id, name: files.name })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(and(eq(fileVersions.derivativeStatus, "ready"), current, noThumb(fileVersions.id)))
      .orderBy(desc(fileVersions.uploadedAt))
      .limit(limit * 4);
    for (const r of models) {
      if (m >= limit) break;
      if (fileThumbSource(r.name) === "model" && (await queueFileThumbnail(db, jobs, r.id, { background: true }))) m++;
    }
  }
  return { drawings: d, models: m };
}

/** Registers the job and the follow-ups: a model's thumbnail after its conversion (and reconversion). */
export function registerFileThumbnails(deps: FileThumbDeps): void {
  const { db, jobs } = deps;
  jobs.register(FILE_THUMB_JOB, (job) => buildFileThumbnail(deps, String(job.payload.versionId), Number(job.payload.deferrals ?? 0)));
  jobs.onIndexed(async (versionId) => {
    // Also when only the index failed: the viewer file may still be ready (checked here).
    const [v] = await db
      .select({ status: fileVersions.derivativeStatus, name: files.name })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(eq(fileVersions.id, versionId));
    if (v?.status === "ready" && fileThumbSource(v.name) === "model" && modelThumbMaxBytes() > 0) await queueFileThumbnail(db, jobs, versionId, { force: true });
  });
}
