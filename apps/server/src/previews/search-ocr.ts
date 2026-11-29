/**
 * OCR of scanned PDFs for search (issue #191 B8, docs/features/DOCUMENT_SEARCH.md#ocr).
 *
 * When the text of a PDF version is read (previews/service.ts, "text" preview) and some pages have
 * no text layer, the "pdf_ocr" job (bulk lane) reads those pages with Tesseract: the engine, the
 * bundled English and Turkish models and the page rendering of drawing sheets OCR (sheets/ocr.ts),
 * whole pages here. The text goes into version_texts at its page (pages stay separated by form feeds,
 * so "s. N" works) and per page into version_ocr, so reading the PDF again keeps it without OCR.
 *
 * - Limits per file: SITEKEEP_SEARCH_OCR_MAX_PAGES scanned pages (default 50), files up to
 *   SITEKEEP_SEARCH_OCR_MAX_MB (default 200; larger ones are "skipped", reason "too_large") and
 *   SITEKEEP_SEARCH_OCR_MAX_SECONDS for the whole file (default 900). What is read before a limit
 *   counts ("partial").
 * - Switches: SITEKEEP_SEARCH_OCR=off, and the installation's OCR switch (Administration → Privacy,
 *   with SITEKEEP_SHEETS_OCR=off); when off, versions are "skipped" with reason "disabled".
 * - Idempotent and retry-safe: a version already read (done / partial / skipped) is left alone unless
 *   the job says `force`; every write is an upsert. Existing PDFs are read only when a project
 *   administrator asks (POST /projects/:pid/search/ocr), never all at once by themselves.
 */
import { stat } from "node:fs/promises";
import { and, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { PdfOcrStatus, PdfOcrSummaryDto } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { fileVersions, files, jobs as jobsTable, versionOcr, versionPreviews, versionTexts } from "../db/schema.js";
import type { JobQueue, JobRow } from "../jobs/queue.js";
import type { Storage } from "../core/platform/storage.js";
import { PdfReadError, extractPdfText } from "../docintel/extract.js";
import { ocrDisabledByEnv, ocrEnabledForInstance, ocrPdfPages } from "../sheets/ocr.js";
import { joinPdfPages, pdfPageStrings, saveText } from "./service.js";

export const PDF_OCR_JOB = "pdf_ocr";
export const PDF_OCR_BACKFILL_JOB = "pdf_ocr_backfill";
/** PDF pages read for search text (as the text preview). */
const PDF_TEXT_PAGES = 200;
/** The whole page is read. */
const FULL_PAGE = { x0: 0, y0: 0, x1: 1, y1: 1 };
/** Versions queued by one backfill run. */
const BACKFILL_MAX = 5000;

const envNumber = (name: string, def: number, min: number, max: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.min(max, Math.max(min, Math.round(v))) : def;
};

/** Limits per file (read at call time so tests and operators can change them). */
export function searchOcrLimits(): PdfOcrSummaryDto["limits"] {
  return {
    pages: envNumber("SITEKEEP_SEARCH_OCR_MAX_PAGES", 50, 1, 500),
    megabytes: envNumber("SITEKEEP_SEARCH_OCR_MAX_MB", 200, 1, 5000),
    seconds: envNumber("SITEKEEP_SEARCH_OCR_MAX_SECONDS", 900, 10, 86_400),
  };
}

/** OCR for search runs: not off on the server (SITEKEEP_SEARCH_OCR) nor for the installation. */
export async function searchOcrEnabled(db: Db): Promise<boolean> {
  return !ocrDisabledByEnv(process.env.SITEKEEP_SEARCH_OCR) && (await ocrEnabledForInstance(db));
}

/** Pages of a read PDF without a text layer (1-based numbers). */
export function scannedPages(out: Awaited<ReturnType<typeof extractPdfText>>): number[] {
  return out.pages.filter((p) => !p.items.some((i) => i.s.trim()) && p.width > 0 && p.height > 0).map((p) => p.n);
}

/**
 * Puts text read by OCR earlier into the pages that have none. `known`: the version has an OCR
 * result (any status but queued / failed), so it is not queued again.
 */
export async function withOcrText(db: Db, versionId: string, pages: string[]): Promise<{ texts: string[]; known: boolean }> {
  const [row] = await db.select().from(versionOcr).where(eq(versionOcr.versionId, versionId));
  if (!row) return { texts: pages, known: false };
  const texts = pages.map((t, i) => (t.trim() ? t : (row.pageTexts[String(i + 1)] ?? t)));
  return { texts, known: row.status !== "queued" && row.status !== "failed" };
}

async function setOcr(db: Db, versionId: string, projectId: string, set: Partial<typeof versionOcr.$inferInsert> & { status: PdfOcrStatus }) {
  const values = { reason: null, ...set, updatedAt: new Date() };
  await db
    .insert(versionOcr)
    .values({ versionId, projectId, ...values })
    .onConflictDoUpdate({ target: versionOcr.versionId, set: values });
}

/** Queues the OCR of a version (a version already queued or read is not queued again unless `force`). */
export async function queuePdfOcr(db: Db, jobs: JobQueue | null, versionId: string, projectId: string, force = false): Promise<boolean> {
  const [row] = await db.select({ status: versionOcr.status }).from(versionOcr).where(eq(versionOcr.versionId, versionId));
  if (row && !force && row.status !== "failed") return false;
  await setOcr(db, versionId, projectId, { status: "queued" });
  const payload = { versionId, ...(force ? { force: true } : {}) };
  if (jobs) await jobs.enqueue(PDF_OCR_JOB, payload);
  else await db.insert(jobsTable).values({ kind: PDF_OCR_JOB, payload });
  return true;
}

export interface SearchOcrDeps {
  db: Db;
  storage: Storage;
  log?: (msg: string, extra?: unknown) => void;
}

/** Job handler: OCR of the scanned pages of one PDF version. */
export async function runPdfOcrJob(deps: SearchOcrDeps, job: JobRow): Promise<void> {
  const { db } = deps;
  const versionId = String(job.payload.versionId);
  const force = job.payload.force === true;
  const [row] = await db
    .select({ v: fileVersions, f: files })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(eq(fileVersions.id, versionId));
  if (!row) return; // deleted meanwhile
  const projectId = row.f.projectId;
  const [prev] = await db.select().from(versionOcr).where(eq(versionOcr.versionId, versionId));
  if (prev && !force && (prev.status === "done" || prev.status === "partial" || prev.status === "skipped")) return;
  if (!(await searchOcrEnabled(db))) return setOcr(db, versionId, projectId, { status: "skipped", reason: "disabled" });
  const limits = searchOcrLimits();
  if (row.v.size > limits.megabytes * 1024 * 1024) return setOcr(db, versionId, projectId, { status: "skipped", reason: "too_large" });

  try {
    await deps.storage.withLocalCopy(row.v.storageKey, async (filePath) => {
      if ((await stat(filePath)).size > limits.megabytes * 1024 * 1024) {
        await setOcr(db, versionId, projectId, { status: "skipped", reason: "too_large" });
        return;
      }
      const parsed = await extractPdfText({ filePath }, { maxPages: PDF_TEXT_PAGES, timeoutMs: 300_000 });
      const scans = scannedPages(parsed);
      if (!scans.length) {
        await setOcr(db, versionId, projectId, { status: "done", scannedPages: 0, pageTexts: {} });
        return;
      }
      let stopped: "deadline" | "error" | "unavailable" | null = null;
      const read = await ocrPdfPages(
        filePath,
        scans.map((n) => ({ n, box: FULL_PAGE })),
        (m) => deps.log?.(`search OCR of ${versionId}: ${m}`),
        { maxPages: limits.pages, deadline: Date.now() + limits.seconds * 1000, onStop: (r) => (stopped ??= r) },
      );
      if (stopped === "unavailable") throw new Error("OCR engine unavailable");
      const pageTexts: Record<string, string> = {};
      let weighted = 0;
      let chars = 0;
      for (const p of parsed.pages) {
        const r = read.get(p.n);
        if (!r) continue;
        p.items = r.items;
        const text = pdfPageStrings({ ...parsed, pages: [p] })[0]!.trim();
        if (text) pageTexts[String(p.n)] = text;
        weighted += r.confidence * text.length;
        chars += text.length;
      }
      // Pages read earlier (a run that stopped at a limit) are kept.
      const merged = { ...(prev?.pageTexts ?? {}), ...pageTexts };
      const pages = pdfPageStrings(parsed).map((t, i) => (t.trim() ? t : (merged[String(i + 1)] ?? "")));
      await saveText(db, versionId, projectId, "pdf", joinPdfPages(pages), parsed.pageCount > PDF_TEXT_PAGES);
      const reason = stopped === "deadline" ? "time_limit" : stopped === "error" ? "page_error" : scans.length > limits.pages ? "page_limit" : null;
      await setOcr(db, versionId, projectId, {
        status: reason ? "partial" : "done",
        reason,
        pageTexts: merged,
        scannedPages: scans.length,
        confidence: chars ? Math.round((weighted / chars) * 100) / 100 : null,
      });
    });
  } catch (err) {
    if (err instanceof PdfReadError) return setOcr(db, versionId, projectId, { status: "skipped", reason: "unreadable" });
    await setOcr(db, versionId, projectId, { status: "failed", reason: (err instanceof Error ? err.message : String(err)).slice(0, 500) });
    throw err;
  }
}

/**
 * Current PDF versions of a project that may hold scanned pages and were never given to OCR: no
 * text at all, or a page without text (an empty page between form feeds, or at either end).
 */
export async function scanCandidates(db: Db, projectId: string, limit = BACKFILL_MAX): Promise<string[]> {
  const content = sql`${versionTexts.content}`;
  // Fewer pages in the text than in the PDF: texts saved before #191 B8 lost empty pages at the ends.
  const pagesInText = sql`(length(${content}) - length(replace(${content}, chr(12), '')) + 1)`;
  const pageCount = sql`(select (vp.meta ->> 'pageCount')::int from ${versionPreviews} vp where vp.version_id = ${fileVersions.id} and vp.kind = 'text')`;
  const emptyPage = sql`(${content} like ${"%\f\n\n\f%"} or left(${content}, 1) = chr(12) or right(${content}, 1) = chr(12)
    or coalesce(${pageCount}, 0) > ${pagesInText})`;
  const rows = await db
    .select({ id: fileVersions.id })
    .from(files)
    .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
    .leftJoin(versionTexts, eq(versionTexts.versionId, fileVersions.id))
    .where(
      and(
        eq(files.projectId, projectId),
        isNull(files.deletedAt),
        sql`lower(${files.name}) like '%.pdf'`,
        or(isNull(versionTexts.versionId), emptyPage),
        notExists(db.select({ x: sql`1` }).from(versionOcr).where(eq(versionOcr.versionId, fileVersions.id))),
      ),
    )
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Job handler: queues the OCR of a project's PDFs that may be scans (administrator's backfill). */
export async function runPdfOcrBackfillJob(deps: SearchOcrDeps, jobs: JobQueue, job: JobRow): Promise<void> {
  const projectId = String(job.payload.projectId);
  for (const id of await scanCandidates(deps.db, projectId)) await queuePdfOcr(deps.db, jobs, id, projectId);
}

/** Queues the backfill of a project (once: a waiting run is not doubled). */
export async function queuePdfOcrBackfill(db: Db, jobs: JobQueue | null, projectId: string): Promise<void> {
  const waiting = await db
    .select({ payload: jobsTable.payload })
    .from(jobsTable)
    .where(and(eq(jobsTable.kind, PDF_OCR_BACKFILL_JOB), inArray(jobsTable.status, ["queued", "running"])));
  if (waiting.some((j) => j.payload.projectId === projectId)) return;
  if (jobs) await jobs.enqueue(PDF_OCR_BACKFILL_JOB, { projectId });
  else await db.insert(jobsTable).values({ kind: PDF_OCR_BACKFILL_JOB, payload: { projectId } });
}

/** OCR state of a project's PDFs (counts per status, pages read). */
export async function pdfOcrSummary(db: Db, projectId: string): Promise<PdfOcrSummaryDto> {
  const rows = await db
    .select({
      status: versionOcr.status,
      n: sql<number>`count(*)::int`,
      pages: sql<number>`coalesce(sum((select count(*) from jsonb_object_keys(${versionOcr.pageTexts}))), 0)::int`,
    })
    .from(versionOcr)
    .where(eq(versionOcr.projectId, projectId))
    .groupBy(versionOcr.status);
  return {
    counts: Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])),
    pages: rows.reduce((s, r) => s + Number(r.pages), 0),
    enabled: await searchOcrEnabled(db),
    limits: searchOcrLimits(),
  };
}

export function registerSearchOcrJobs(jobs: JobQueue, deps: SearchOcrDeps): void {
  jobs.register(PDF_OCR_JOB, (job) => runPdfOcrJob(deps, job), { retryable: true });
  jobs.register(PDF_OCR_BACKFILL_JOB, (job) => runPdfOcrBackfillJob(deps, jobs, job), { retryable: true });
}
