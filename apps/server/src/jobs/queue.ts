import { createReadStream, existsSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { splitExtension, type IfcConversionTiming, type IfcSummary, type ViewerFileFormat } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { fileVersions, files, jobs } from "../db/schema.js";
import type { Storage } from "../core/platform/storage.js";
import { saveVersionIndex } from "./version-index.js";
import { converterVersion, modelFormatFor } from "../files/model-formats.js";
import { DEFAULT_LANGUAGE, tFor } from "../i18n/index.js";
import { declareRetryableKind, formatJobError, retryDecision } from "./errors.js";
import { availableMemoryMb, conversionLimits, moduleConverterCapMb, threadEstimateMb, type ConversionLimits } from "./conversion-capacity.js";
import { countIndexFile } from "../model/geometry-count.js";

/** Job errors are stored and shown later: the installation's language. */
const t = tFor(DEFAULT_LANGUAGE);
const errorTexts = { ifcReader: t("jobs:queue.ifcReaderError"), unknown: t("jobs:queue.unknownError") };

export type JobRow = typeof jobs.$inferSelect;
export type JobHandler = (job: JobRow) => Promise<void>;

/**
 * Which line a job kind waits in (docs/server/jobs.md#lanes). "interactive": short work a person is
 * waiting for (Forma sync, an Autodesk file import, an element index); "bulk" (default): long work
 * that comes in heaps (previews of large drawings, sheet and text extraction, conversions, exports).
 * Each lane runs one job at a time, so an interactive job never waits behind a bulk one and the bulk
 * lane still moves while interactive jobs come in; at most two jobs run at once (2 vCPU / 4 GB VM).
 */
export type JobLane = "interactive" | "bulk";

export interface JobKindOptions {
  /** Default "bulk". */
  lane?: JobLane;
  /**
   * The handler is idempotent: a transient failure (network, HTTP 429/502/503/504) runs it again after
   * the backoff, at most MAX_JOB_ATTEMPTS runs in all (SDK 0.23.0). Default false: a failure is final.
   */
  retryable?: boolean;
}

/** Core kinds in the interactive lane; modules declare theirs with register(kind, handler, { lane }). */
const CORE_INTERACTIVE_KINDS = ["ifc_index"];
/**
 * The work queued for every stored version (files/new-version.ts queueVersionWork): viewer previews,
 * IFC derivative, title block check, sheets, OCR. It comes in heaps (an import of a hundred files),
 * so in its lane it waits behind other kinds (a clash test, an export a person asked for).
 */
const VERSION_WORK_KINDS = ["version_preview", "ifc_to_frag", "docintel_extract", "sheets_extract", "sheet_thumbnails", "pdf_ocr", "file_thumbnail"];
type Handler = JobHandler;
/**
 * Called after an IFC version's element index was written (ok) or could not be built (not ok), by
 * any path: upload, WOPI, AEC Pilot, developer upload, index backfill.
 */
export type IndexListener = (versionId: string, ok: boolean, error?: string) => Promise<void>;

/**
 * Straight pieces per full circle in viewer derivatives (web-ifc CIRCLE_SEGMENTS). web-ifc's 12
 * drew round eaves as polygons whose flat sides sank up to 4 % of the radius inside the true
 * circle, so pre-faceted members behind them showed through. 48 keeps that under 0,25 %
 * (≈ 9 mm at r = 4 m); curved elements get ~4× the triangles. CDE_IFC_CIRCLE_SEGMENTS overrides.
 */
export const DEFAULT_CIRCLE_SEGMENTS = 48;

/**
 * Version of the conversion itself, for fixes that need old derivatives rebuilt:
 *   1 = CIRCLE_SEGMENTS setting (48), 2 = consistent winding of closed meshes, 3 = colours for unstyled elements (ifc-worker.ts).
 */
export const GEOMETRY_REVISION = 3;

/** "9.5 s" / "570 s" for the server log. */
function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}

/** Revision a derivative was built with (missing = 1, or older when circleSegments is missing too). */
export function derivativeRevision(summary: IfcSummary | null | undefined): number {
  return summary?.geometry?.revision ?? (summary?.geometry ? 1 : 0);
}

/** Segments a derivative was built with (missing = before the setting existed, web-ifc's 12). */
export function derivativeCircleSegments(summary: IfcSummary | null | undefined): number {
  return summary?.geometry?.circleSegments ?? 12;
}

export interface JobQueueOptions {
  pollMs?: number;
  /** Max time for one IFC conversion. */
  timeoutMs?: number;
  /** web-ifc CIRCLE_SEGMENTS for viewer derivatives (default DEFAULT_CIRCLE_SEGMENTS). */
  circleSegments?: number;
  log?: (msg: string, extra?: unknown) => void;
  /** Conversion limits (default from the environment, jobs/conversion-capacity.ts). */
  conversion?: Partial<ConversionLimits>;
  /** MemAvailable in MB (tests replace it). */
  availableMemoryMb?: () => Promise<number>;
}

/** A model conversion running in this process: its version and how many worker threads it uses. */
interface RunningConversion {
  versionId: string;
  threads: number;
}

/**
 * A small database-backed job queue: two lanes (interactive, bulk), one job at a time in each. Jobs survive restarts: anything
 * left "running" after a crash is queued again on start.
 */
export class JobQueue {
  private timer: NodeJS.Timeout | null = null;
  private readonly busy: Record<JobLane, boolean> = { interactive: false, bulk: false };
  private readonly lanes = new Map<string, JobLane>(CORE_INTERACTIVE_KINDS.map((k) => [k, "interactive"]));
  private stopped = true;
  private readonly handlers = new Map<string, Handler>();
  private readonly indexListeners: IndexListener[] = [];
  /** Model conversions running now, by job id (conversion-capacity.ts). */
  private readonly conversions = new Map<string, RunningConversion>();
  private readonly limits: ConversionLimits;
  /** The extra conversion lane (CDE_CONVERSION_CONCURRENCY ≥ 2) is filling its slots. */
  private filling = false;

  constructor(
    private readonly db: Db,
    private readonly storage: Storage,
    private readonly opts: JobQueueOptions = {},
  ) {
    this.handlers.set("ifc_to_frag", (job) => this.ifcToFrag(job));
    this.handlers.set("ifc_index", (job) => this.ifcIndex(job));
    this.limits = { ...conversionLimits(), ...opts.conversion };
  }

  private freeMemoryMb(): Promise<number> {
    return (this.opts.availableMemoryMb ?? availableMemoryMb)();
  }

  private threadsInUse(except?: string): number {
    let n = 0;
    for (const [id, c] of this.conversions) if (id !== except) n += c.threads;
    return n;
  }

  /** Memory a conversion of this version needs (a module's converter cap for e.g. Revit, else its IFC's estimate). */
  private async conversionNeedMb(job: JobRow): Promise<number> {
    const [row] = await this.db
      .select({ size: fileVersions.size, name: files.name })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(eq(fileVersions.id, String(job.payload.versionId)));
    if (!row) return threadEstimateMb(0);
    if (splitExtension(row.name).extension.toLowerCase() === "ifc") return threadEstimateMb(row.size);
    // A converted model: the module's converter first (capped), then an IFC several times the file.
    return Math.max(moduleConverterCapMb(), threadEstimateMb(row.size * 6));
  }

  /**
   * Whether a conversion may start now. The first always may (as before: one at a time); another only
   * with CDE_CONVERSION_CONCURRENCY ≥ 2, a free conversion thread (two cores stay for web requests)
   * and MemAvailable ≥ CDE_CONVERSION_MIN_FREE_MB + its need.
   */
  private async conversionRoom(job: JobRow): Promise<boolean> {
    if (!this.conversions.size) return true;
    if (this.conversions.size >= this.limits.concurrency) return false;
    if (this.threadsInUse() + 1 > this.limits.threads) return false;
    const free = await this.freeMemoryMb();
    const need = await this.conversionNeedMb(job);
    return free >= this.limits.minFreeMb + need;
  }

  /**
   * Whether a running conversion may build its index and viewer file in two threads: allowed by
   * CDE_CONVERSION_PARALLEL, a second thread within the thread budget and MemAvailable ≥
   * CDE_CONVERSION_PARALLEL_FREE_MB + that thread's estimate. Takes the thread when it may.
   */
  private async takeSecondThread(jobId: string, ifcBytes: number): Promise<boolean> {
    if (!this.limits.parallel) return false;
    const own = this.conversions.get(jobId);
    if (this.threadsInUse(jobId) + 2 > this.limits.threads) return false;
    const free = await this.freeMemoryMb();
    if (free < this.limits.parallelFreeMb + threadEstimateMb(ifcBytes)) return false;
    if (own) own.threads = 2;
    return true;
  }

  /** Curve tessellation new derivatives are built with. */
  get circleSegments(): number {
    return this.opts.circleSegments ?? DEFAULT_CIRCLE_SEGMENTS;
  }

  /** Called after a version's element index was saved (e.g. 4D link rules follow new versions). */
  onIndexSaved(fn: (versionId: string) => Promise<void>): void {
    this.onIndexed(async (versionId, ok) => {
      if (ok) await fn(versionId);
    });
  }

  /**
   * Adds a job kind (feature modules register their handlers, e.g. "clash_test"). `options.lane`:
   * "interactive" for short work a person waits for (SDK 0.22.0); default "bulk".
   */
  register(kind: string, handler: Handler, options: JobKindOptions = {}): void {
    this.handlers.set(kind, handler);
    if (options.lane) this.lanes.set(kind, options.lane);
    if (options.retryable) declareRetryableKind(kind);
  }

  /** The lane of a job kind (unknown kinds: bulk). */
  laneOf(kind: string): JobLane {
    return this.lanes.get(kind) ?? "bulk";
  }

  private interactiveKinds(): string[] {
    return [...this.lanes].filter(([, lane]) => lane === "interactive").map(([kind]) => kind);
  }

  /** Runs after every element index (e.g. parameter change re-checks). Errors are logged, never fail the job. */
  onIndexed(listener: IndexListener): void {
    this.indexListeners.push(listener);
  }

  private async indexed(versionId: string, ok: boolean, error?: string): Promise<void> {
    for (const fn of this.indexListeners) {
      try {
        await fn(versionId, ok, error);
      } catch (err) {
        this.opts.log?.(`index listener for ${versionId} failed`, formatJobError(err, errorTexts).detail);
      }
    }
  }

  /** Queues a job and returns its id. `runAfter`: not started before then (e.g. a batch that collects for a while). */
  async enqueue(kind: string, payload: Record<string, unknown>, opts: { runAfter?: Date } = {}): Promise<string> {
    const [row] = await this.db
      .insert(jobs)
      .values({ kind, payload, ...(opts.runAfter ? { runAfter: opts.runAfter } : {}) })
      .returning({ id: jobs.id });
    if (!this.stopped) setImmediate(() => void this.tick());
    return row!.id;
  }

  /** Puts a failed job back in the queue as new (the administrators' "Retry"). False when it is not failed (any more). */
  async requeueFailed(jobId: string): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ status: "queued", attempts: 0, error: null, startedAt: null, finishedAt: null, runAfter: null })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, "failed")))
      .returning({ id: jobs.id });
    if (rows.length && !this.stopped) setImmediate(() => void this.tick());
    return rows.length > 0;
  }

  async start(): Promise<void> {
    await this.db.update(jobs).set({ status: "queued" }).where(eq(jobs.status, "running"));
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), this.opts.pollMs ?? 2000);
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs queued jobs until none are left, interactive ones first (used by tests and the CLI). */
  async drain(): Promise<void> {
    while ((await this.runNext("interactive")) || (await this.runNext("bulk"))) {
      /* keep going */
    }
  }

  /**
   * Both lanes, each on its own: a long bulk job does not hold the interactive lane. With
   * CDE_CONVERSION_CONCURRENCY ≥ 2, extra conversions start beside the bulk lane while there is room.
   */
  private async tick(): Promise<void> {
    await Promise.all([this.runLane("interactive"), this.runLane("bulk"), this.fillConversions()]);
  }

  /** Starts queued conversions beside the bulk lane while conversionRoom allows (never the first one: that is the bulk lane's). */
  private async fillConversions(): Promise<void> {
    if (this.limits.concurrency < 2 || this.filling || this.stopped) return;
    this.filling = true;
    try {
      while (!this.stopped && this.conversions.size > 0 && this.conversions.size < this.limits.concurrency) {
        const job = await this.nextJob("bulk", { only: ["ifc_to_frag"] });
        if (!job || !(await this.conversionRoom(job))) break;
        const claimed = await this.claim(job);
        if (!claimed) continue;
        void this.execute(claimed).finally(() => setImmediate(() => void this.tick()));
      }
    } finally {
      this.filling = false;
    }
  }

  private async runLane(lane: JobLane): Promise<void> {
    if (this.busy[lane]) return;
    this.busy[lane] = true;
    try {
      while (!this.stopped && (await this.runNext(lane))) {
        /* keep going */
      }
    } finally {
      this.busy[lane] = false;
    }
  }

  private async runNext(lane: JobLane): Promise<boolean> {
    let job = await this.nextJob(lane);
    // A conversion while another runs only when there is room (conversionRoom); else the lane takes other work.
    if (job?.kind === "ifc_to_frag" && !(await this.conversionRoom(job))) job = await this.nextJob(lane, { except: ["ifc_to_frag"] });
    if (!job) return false;
    const claimed = await this.claim(job);
    if (claimed) await this.execute(claimed);
    return true;
  }

  /** The next queued job of a lane (`only` / `except`: kinds), never a second conversion of a version being converted. */
  private async nextJob(lane: JobLane, filter: { only?: string[]; except?: string[] } = {}): Promise<JobRow | undefined> {
    const interactive = this.interactiveKinds();
    if (lane === "interactive" && !interactive.length) return undefined;
    const converting = [...this.conversions.values()].map((c) => c.versionId);
    const [job] = await this.db
      .select()
      .from(jobs)
      // A job waiting for its retry (runAfter) is skipped until then.
      .where(
        and(
          eq(jobs.status, "queued"),
          or(isNull(jobs.runAfter), lte(jobs.runAfter, new Date())),
          lane === "interactive" ? inArray(jobs.kind, interactive) : interactive.length ? notInArray(jobs.kind, interactive) : undefined,
          filter.only ? inArray(jobs.kind, filter.only) : undefined,
          filter.except ? notInArray(jobs.kind, filter.except) : undefined,
          converting.length ? or(ne(jobs.kind, "ifc_to_frag"), notInArray(sql`coalesce(${jobs.payload}->>'versionId', '')`, converting)) : undefined,
        ),
      )
      // Priority within the lane, then oldest first:
      // 0. any other kind (a clash test, an IDS check, an export: one job a person started);
      // 1. per-version work (previews, derivatives) of an upload;
      // 2. background work (payload.background): start-up backfill and reconversion (#158) and the
      //    per-version work of bulk imports (Autodesk import, project restore).
      // A lower tier only waits while a higher one has queued jobs, so it still runs once those are done.
      .orderBy(
        sql`case when coalesce((${jobs.payload}->>'background')::boolean, false) then 2 when ${inArray(jobs.kind, VERSION_WORK_KINDS)} then 1 else 0 end`,
        asc(jobs.createdAt),
      )
      .limit(1);
    return job;
  }

  /** Marks a queued job running; null when another runner took it first. A conversion is counted from here on. */
  private async claim(job: JobRow): Promise<JobRow | null> {
    const claimed = await this.db
      .update(jobs)
      .set({ status: "running", startedAt: new Date(), attempts: sql`${jobs.attempts} + 1` })
      .where(and(eq(jobs.id, job.id), eq(jobs.status, "queued")))
      .returning();
    if (!claimed.length) return null;
    if (job.kind === "ifc_to_frag") this.conversions.set(job.id, { versionId: String(job.payload.versionId), threads: 1 });
    return claimed[0]!;
  }

  private async execute(claimed: JobRow): Promise<void> {
    const job = claimed;
    const handler = this.handlers.get(job.kind);
    try {
      if (!handler) throw new Error(`Unknown job kind ${job.kind}`);
      await handler(claimed);
      await this.db.update(jobs).set({ status: "done", finishedAt: new Date() }).where(eq(jobs.id, job.id));
    } catch (err) {
      // The job keeps a readable message; the technical detail goes to the server log.
      const { message, detail } = formatJobError(err, errorTexts);
      const decision = retryDecision(job.kind, claimed.attempts, err);
      if (decision.retry) {
        // A transient failure (network, 429/502/503/504): queued again after the backoff, the error stays visible meanwhile.
        this.opts.log?.(`job ${job.kind} ${job.id} failed (attempt ${claimed.attempts}), retrying in ${Math.round(decision.delayMs / 1000)} s`, detail);
        await this.db
          .update(jobs)
          .set({ status: "queued", error: message, runAfter: new Date(Date.now() + decision.delayMs) })
          .where(eq(jobs.id, job.id));
      } else {
        this.opts.log?.(`job ${job.kind} ${job.id} failed`, detail);
        await this.db
          .update(jobs)
          .set({ status: "failed", error: message, finishedAt: new Date() })
          .where(eq(jobs.id, job.id));
      }
    } finally {
      this.conversions.delete(job.id);
    }
  }

  /**
   * IFC → Fragments. `upgrade: true` rebuilds a ready derivative (new tessellation) without taking
   * the model offline: the old file is served until the new one replaces it, and stays when the
   * rebuild fails. Only the geometry changes, so the element index and its listeners are left alone.
   *
   * `reconvert: true` (a model a module converts, e.g. .rvt) converts the stored file again instead of
   * reading the kept IFC (a new converter version, "Convert again"): in place like `upgrade` when the version
   * has a model, and the element index is rebuilt too, since the elements may differ.
   */
  private async ifcToFrag(job: JobRow): Promise<void> {
    const versionId = String(job.payload.versionId);
    const reconvert = job.payload.reconvert === true;
    const upgrade = job.payload.upgrade === true || reconvert;
    const [row] = await this.db
      .select({ v: fileVersions, projectId: files.projectId, name: files.name })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(eq(fileVersions.id, versionId));
    if (!row) throw new Error(`Version ${versionId} not found`);
    const started = Date.now();
    // Time the job waited in the queue since it was (last) queued: a retry waits from its backoff on.
    const queuedSince = Math.max(job.createdAt.getTime(), job.runAfter?.getTime() ?? 0);
    const queuedMs = job.startedAt ? Math.max(0, job.startedAt.getTime() - queuedSince) : null;
    const inPlace = upgrade && row.v.derivativeStatus === "ready" && !!row.v.derivativeKey;
    if (!inPlace) {
      await this.db
        .update(fileVersions)
        .set({ derivativeStatus: "processing", derivativeError: null })
        .where(eq(fileVersions.id, versionId));
    }
    const tmp = path.join(os.tmpdir(), `7dcde-${randomUUID()}.frag`);
    // The comparison index is written next to the fragments output.
    const tmpIndex = `${tmp}.index.json`;
    const circleSegments = this.circleSegments;
    let input: IfcInput | null = null;
    try {
      const convertStarted = Date.now();
      input = await this.ifcInput(row.v, row.name, { fresh: reconvert });
      // A module's conversion to IFC (Revit), null when the IFC was there already.
      const convertMs = input.converted ? Date.now() - convertStarted : null;
      const viewerStarted = Date.now();
      const withIndex = !inPlace || reconvert;
      // Index and viewer file in two threads when the memory and the cores allow it (conversion-capacity.ts).
      const parallel = withIndex && (await this.takeSecondThread(job.id, (await stat(input.path)).size));
      const { summary, index, viewer } = await runIfcWorker(
        input.path,
        tmp,
        this.opts.timeoutMs,
        withIndex ? tmpIndex : undefined,
        circleSegments,
        { parallel, nice: this.limits.nice },
      );
      const viewerMs = Date.now() - viewerStarted;
      const stored = await this.storage.put(createReadStream(tmp), `projects/${row.projectId}/derivatives`);
      // A freshly converted model keeps its IFC (download, later rebuilds read it instead of converting).
      const keptIfc = input.converted ? (await this.storage.put(createReadStream(input.path), `projects/${row.projectId}/derivatives`)).key : null;
      // And the list of its 3D views the converter wrote beside it (Revit, Connect 0.15.0): the viewer opens the
      // model's default view from it. A rebuild from the kept IFC keeps the stored list (source from the summary).
      const viewsKey = input.converted ? await this.keepViewsFile(input.viewsFile, row.projectId, versionId) : undefined;
      let indexed: { ok: boolean; error?: string } = { ok: false, error: t("jobs:queue.indexNotCreated") };
      if (index && "elementCount" in index) {
        await saveVersionIndex(this.db, this.storage, versionId, row.projectId, tmpIndex, index.elementCount);
        indexed = { ok: true };
      } else if (index) {
        this.opts.log?.(`comparison index of ${versionId} failed`, index.error);
        indexed = { ok: false, error: formatJobError(index.error, errorTexts).message };
      }
      // A converted model (Revit): how its elements are drawn, from the new index (model/geometry.ts). A rebuilt
      // index drops an older count; one that cannot be made now is made when the viewer first asks.
      let source = input.source;
      if (source && input.converted) {
        const { viewsFile: _file, viewsKey: _old, ...rest } = source as IfcSummary["source"] & { viewsFile?: string };
        source = { ...rest, ...(viewsKey && { viewsKey }) };
      }
      if (source && withIndex) {
        const { geometry: _old, ...rest } = source;
        const geometry = indexed.ok ? await countIndexFile(tmpIndex, row.name).catch(() => null) : null;
        source = { ...rest, ...(geometry && { geometry }) };
      }
      // Keeps what only later steps add to the summary (the BCF scene offset of the same import).
      const keep = inPlace && row.v.ifcSummary?.sceneOffset ? { sceneOffset: row.v.ifcSummary.sceneOffset } : {};
      // How long it took and where (sitekeep-internal#322: slow conversions visible on the version).
      const conversion: IfcConversionTiming = {
        at: new Date().toISOString(),
        queuedMs,
        convertMs,
        viewerMs,
        totalMs: Date.now() - started,
        attempts: job.attempts,
        threads: parallel ? 2 : 1,
        ...(input.converted && input.source?.peakMemoryMb != null && { peakMemoryMb: input.source.peakMemoryMb }),
      };
      this.opts.log?.(`model ${versionId} (${row.name}) ready in ${seconds(conversion.totalMs)}`, {
        queued: queuedMs === null ? null : seconds(queuedMs),
        convert: convertMs === null ? null : seconds(convertMs),
        viewer: seconds(viewerMs),
        peakMemoryMb: conversion.peakMemoryMb ?? null,
        tool: input.source?.tool ?? null,
      });
      await this.db
        .update(fileVersions)
        .set({
          derivativeStatus: "ready",
          derivativeKey: stored.key,
          ifcSummary: {
            ...summary,
            ...keep,
            geometry: { circleSegments, revision: GEOMETRY_REVISION },
            conversion,
            ...(source && { source }),
            ...(viewer && { viewerFile: viewer }),
          },
          ...(keptIfc && { ifcKey: keptIfc, converter: input.source?.tool ?? row.v.converter }),
        })
        .where(eq(fileVersions.id, versionId));
      if (inPlace && row.v.derivativeKey && row.v.derivativeKey !== stored.key) await this.dropDerivative(row.v.derivativeKey, versionId);
      if (keptIfc && row.v.ifcKey && row.v.ifcKey !== keptIfc) await this.dropDerivative(row.v.ifcKey, versionId);
      const oldViews = row.v.ifcSummary?.source?.viewsKey;
      if (input.converted && oldViews && oldViews !== viewsKey) await this.dropViews(oldViews, versionId);
      if (withIndex) await this.indexed(versionId, indexed.ok, indexed.error);
    } catch (err) {
      const { message } = formatJobError(err, errorTexts);
      // A conversion by a module records the converter it failed with: retried once per converter version.
      const converter = await converterVersion(modelFormatFor(row.name));
      if (retryDecision(job.kind, job.attempts, err).retry) {
        // Run again after the backoff (runNext): the version waits in the queue again ("pending", not "processing")
        // with a note that it will be retried, and the index listeners wait for the final result.
        if (!inPlace)
          await this.db
            .update(fileVersions)
            .set({ derivativeStatus: "pending", derivativeError: t("jobs:queue.retrying") })
            .where(eq(fileVersions.id, versionId));
      } else if (!inPlace) {
        await this.db
          .update(fileVersions)
          .set({ derivativeStatus: "failed", derivativeError: message.slice(0, 1000), ...(converter && { converter }) })
          .where(eq(fileVersions.id, versionId));
        await this.indexed(versionId, false, message);
      } else if (converter && reconvert) {
        // The model built before stays; the new converter is not tried again on its own.
        await this.db.update(fileVersions).set({ converter }).where(eq(fileVersions.id, versionId));
      }
      throw err;
    } finally {
      await input?.cleanup();
      await rm(tmp, { force: true });
      await rm(tmpIndex, { force: true });
    }
  }

  /**
   * The IFC file of a version: the stored file itself, or for a format a module converts (Connect: Revit
   * .rvt, files/model-formats.ts) the IFC kept from its last conversion, else (or with `fresh`) a temporary
   * IFC the module writes, removed by `cleanup`.
   */
  private async ifcInput(v: typeof fileVersions.$inferSelect, fileName: string, opts: { fresh?: boolean } = {}): Promise<IfcInput> {
    // Local disk: the stored file itself; object storage: a temporary copy, removed by cleanup.
    const ext = splitExtension(fileName).extension.toLowerCase();
    if (ext === "ifc") {
      const copy = await this.storage.acquireLocal(v.storageKey);
      return { path: copy.path, cleanup: () => copy.release() };
    }
    if (v.ifcKey && !opts.fresh && (await this.storage.exists(v.ifcKey).catch(() => false))) {
      const copy = await this.storage.acquireLocal(v.ifcKey);
      return { path: copy.path, source: v.ifcSummary?.source, cleanup: () => copy.release() };
    }
    const format = modelFormatFor(fileName);
    if (!format) throw new Error(t("jobs:queue.noModelConverter", { ext: ext || fileName }));
    const out = path.join(os.tmpdir(), `7dcde-${randomUUID()}.ifc`);
    let viewsFile: string | undefined;
    const cleanup = async () => {
      await rm(out, { force: true });
      if (viewsFile) await rm(viewsFile, { force: true });
    };
    try {
      const source = await this.storage.withLocalCopy(v.storageKey, (stored) =>
        format.toIfc(stored, out, { timeoutMs: this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS }),
      );
      // Only a file beside the IFC the module wrote is taken (and removed with it).
      if (typeof source.viewsFile === "string" && path.dirname(path.resolve(source.viewsFile)) === path.dirname(out)) viewsFile = source.viewsFile;
      return { path: out, source, converted: true, viewsFile, cleanup };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  /** Stores the converter's views file (removed by the input's cleanup); undefined when there is none or it fails. */
  private async keepViewsFile(file: string | undefined, projectId: string, versionId: string): Promise<string | undefined> {
    if (!file || !existsSync(file)) return undefined;
    try {
      return (await this.storage.put(createReadStream(file), `projects/${projectId}/derivatives`)).key;
    } catch (err) {
      // The model opens without its views (every element shown), as before.
      this.opts.log?.(`views of ${versionId} not stored`, err);
      return undefined;
    }
  }

  /** Removes a replaced views file unless another version's summary still names it (a finished review's copy). */
  private async dropViews(key: string, versionId: string): Promise<void> {
    const [shared] = await this.db
      .select({ id: fileVersions.id })
      .from(fileVersions)
      .where(sql`${fileVersions.ifcSummary}->'source'->>'viewsKey' = ${key}`)
      .limit(1);
    if (shared) return;
    await this.storage.remove(key).catch((err: unknown) => this.opts.log?.(`old views of ${versionId} not removed`, err));
  }

  /**
   * Removes a replaced derivative unless another version still points at it (a finished review
   * gives its output version the source version's derivative).
   */
  private async dropDerivative(key: string, versionId: string): Promise<void> {
    const [shared] = await this.db
      .select({ id: fileVersions.id })
      .from(fileVersions)
      .where(or(eq(fileVersions.derivativeKey, key), eq(fileVersions.ifcKey, key)))
      .limit(1);
    if (shared) return;
    await this.storage.remove(key).catch((err: unknown) => this.opts.log?.(`old derivative of ${versionId} not removed`, err));
  }

  /** Builds only the comparison index of an IFC version (backfill for older versions). */
  private async ifcIndex(job: JobRow): Promise<void> {
    const versionId = String(job.payload.versionId);
    const [row] = await this.db
      .select({ v: fileVersions, projectId: files.projectId, name: files.name })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(eq(fileVersions.id, versionId));
    if (!row) throw new Error(`Version ${versionId} not found`);
    const tmpIndex = path.join(os.tmpdir(), `7dcde-${randomUUID()}.index.json`);
    let input: IfcInput | null = null;
    try {
      input = await this.ifcInput(row.v, row.name);
      const { index } = await runIfcWorker(input.path, null, this.opts.timeoutMs, tmpIndex);
      if (!index || "error" in index) throw new Error(index?.error ?? t("jobs:queue.indexFailed"));
      await saveVersionIndex(this.db, this.storage, versionId, row.projectId, tmpIndex, index.elementCount);
      await this.indexed(versionId, true);
    } finally {
      await input?.cleanup();
      await rm(tmpIndex, { force: true });
    }
  }
}

const require = createRequire(import.meta.url);

export function wasmDir(): string {
  return path.dirname(require.resolve("web-ifc")) + path.sep;
}

function workerPath(): string {
  const here = fileURLToPath(import.meta.url);
  return path.join(path.dirname(here), `ifc-worker${path.extname(here)}`);
}

/** The IFC a job reads: the stored file or a converted temporary one (JobQueue.ifcInput). */
interface IfcInput {
  path: string;
  /** Set when a module converted the file from another format. */
  source?: IfcSummary["source"];
  /** Converted by this job (not the kept IFC): worth keeping. */
  converted?: boolean;
  /** The converter's views file beside the converted IFC (ModelSourceInfo.viewsFile), removed by cleanup. */
  viewsFile?: string;
  cleanup(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 60 * 60_000;

export interface IfcWorkerResult {
  summary: IfcSummary;
  /** Present when an index path was given. */
  index: { elementCount: number } | { error: string } | null;
  /** How the viewer file was written (raw Fragments + brotli); present when an output path was given. */
  viewer?: ViewerFileFormat;
  /** The index and the viewer file were built in two threads at once. */
  parallel?: boolean;
}

export interface IfcWorkerOptions {
  /**
   * Index and viewer file in two worker threads at once (both paths given). The caller decides,
   * jobs/conversion-capacity.ts (memory, cores); without it one thread does both in turn.
   */
  parallel?: boolean;
  /** Linux nice value of the worker threads (conversions give way to web requests). */
  nice?: number;
}

type WorkerDone = {
  type: "done";
  summary?: IfcSummary;
  index?: IfcWorkerResult["index"];
  lacking?: number[] | null;
  viewer?: ViewerFileFormat;
  indexError?: string;
};

/** One worker thread; `done` settles with its "done" message or its error / exit. */
function startWorker(data: Record<string, unknown>): { worker: Worker; done: Promise<WorkerDone> } {
  const worker = new Worker(workerPath(), {
    workerData: { ...data, wasmDir: wasmDir() },
    resourceLimits: { maxOldGenerationSizeMb: 8192 },
  });
  const done = new Promise<WorkerDone>((resolve, reject) => {
    worker.on("message", (msg: { type: string; message?: string }) => {
      if (msg.type === "done") resolve(msg as WorkerDone);
      else if (msg.type === "error") reject(new Error(msg.message));
    });
    worker.on("error", reject);
    worker.on("exit", (code) => {
      if (code !== 0) reject(new Error(t("jobs:queue.ifcExit", { code })));
    });
  });
  // Settled by whoever awaits it; a worker terminated after a failure elsewhere must not crash the process.
  done.catch(() => undefined);
  return { worker, done };
}

/**
 * Runs the IFC worker: summary always, Fragments conversion when `outputPath` is set and the
 * comparison element index when `indexPath` is set. With `opts.parallel` and both paths, the index
 * and the viewer file are built in two threads at once; the viewer thread measures the meshes it
 * tessellates and adds the quantities to the index once that is written.
 */
export async function runIfcWorker(
  inputPath: string,
  outputPath: string | null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  indexPath?: string,
  circleSegments = DEFAULT_CIRCLE_SEGMENTS,
  opts: IfcWorkerOptions = {},
): Promise<IfcWorkerResult> {
  const base = { inputPath, circleSegments, nice: opts.nice };
  const parallel = !!(opts.parallel && outputPath && indexPath);
  const workers = parallel
    ? [startWorker({ ...base, role: "index", indexPath }), startWorker({ ...base, role: "convert", outputPath, indexPath })]
    : [startWorker({ ...base, role: "all", outputPath: outputPath ?? undefined, indexPath })];
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(t("jobs:queue.ifcTimeout"))), timeoutMs);
  });
  try {
    if (!parallel) {
      const r = await Promise.race([workers[0]!.done, timeout]);
      return { summary: r.summary!, index: r.index ?? null, ...(r.viewer && { viewer: r.viewer }) };
    }
    const [indexer, converter] = workers as [ReturnType<typeof startWorker>, ReturnType<typeof startWorker>];
    // The index first (usually done well before the viewer file): its elements lacking quantities go to the converter.
    const indexed = indexer.done.then((r) => {
      const ok = !!r.index && "elementCount" in r.index;
      converter.worker.postMessage(ok ? { type: "lacking", lacking: r.lacking ?? [] } : { type: "no-index" });
      return r;
    });
    const [a, b] = await Promise.race([Promise.all([indexed, converter.done]), timeout]);
    const index = a.index && "elementCount" in a.index && b.indexError ? { error: b.indexError } : (a.index ?? null);
    return { summary: a.summary!, index, ...(b.viewer && { viewer: b.viewer }), parallel: true };
  } finally {
    clearTimeout(timer);
    for (const w of workers) void w.worker.terminate();
  }
}
