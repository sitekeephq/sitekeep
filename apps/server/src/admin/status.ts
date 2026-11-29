/**
 * Yönetim → Sistem Durumu. Public /health stays shallow; this payload is administrators only.
 * docs/onprem/monitoring.md
 */
import { statfs } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { count, max, sql } from "drizzle-orm";
import type { AdminStatusDto, StatusLevel } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { jobs } from "../db/schema.js";
import { appVersion, sourceCommit } from "../app/about.js";
import { runningRelease } from "../updates/routes.js";
import type { Storage, StoragePing } from "../core/platform/storage.js";
import { killSwitchOn } from "../privacy/settings.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GiB = 1024 ** 3;

/** Localhost sample for the team walkthrough; real host metrics stay off this screen. */
export function statusDemoOn(env = process.env): boolean {
  if (env.STATUS_DEMO === "0") return false;
  if (env.STATUS_DEMO === "1") return true;
  return env.NODE_ENV !== "production" && env.NODE_ENV !== "test";
}

function atHour(hour: number, minute: number, dayOffset = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function lastNightBackup(): Date {
  const today = atHour(2, 14);
  return today.getTime() <= Date.now() ? today : atHour(2, 14, -1);
}

function nextNightBackup(): Date {
  const today = atHour(2, 0);
  return today.getTime() > Date.now() ? today : atHour(2, 0, 1);
}

/**
 * The server's own backup reports here: deploy/backup-db.sh (or any host cron) writes this JSON after each run,
 * { "lastSuccessAt", "lastError", "nextAt", "schedule", "copies" }. No file = no schedule. docs/onprem/backups.md
 */
export function backupStatusFile(env = process.env): string {
  return env.SITEKEEP_BACKUP_STATUS_FILE || "/data/backup-status.json";
}

const DAY_MS = 24 * 3600 * 1000;

/** "02:30 UTC" → the next 02:30 UTC after now; anything else → null. */
function nextDailyRun(schedule: string | null, now: number): string | null {
  const m = schedule?.match(/^(\d{1,2}):(\d{2})\s*UTC$/i);
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  if (h > 23 || min > 59) return null;
  const d = new Date(now);
  d.setUTCHours(h, min, 0, 0);
  if (d.getTime() <= now) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

export function readBackupStatus(file = backupStatusFile(), now = Date.now()): AdminStatusDto["backup"] {
  const none = { scheduled: false, lastSuccessAt: null, lastError: null, nextAt: null };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return none;
  }
  const iso = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  const lastSuccessAt = iso(raw.lastSuccessAt);
  const schedule = typeof raw.schedule === "string" && raw.schedule.trim() ? raw.schedule.trim().slice(0, 40) : null;
  let nextAt = iso(raw.nextAt) ?? nextDailyRun(schedule, now);
  if (!nextAt && lastSuccessAt) nextAt = new Date(Date.parse(lastSuccessAt) + DAY_MS).toISOString();
  const lastError = typeof raw.lastError === "string" && raw.lastError.trim() ? raw.lastError.trim().slice(0, 500) : null;
  return {
    scheduled: true,
    lastSuccessAt,
    lastError,
    nextAt,
    source: "host",
    copies: typeof raw.copies === "number" && raw.copies >= 0 ? Math.floor(raw.copies) : null,
    schedule,
    stale: !lastSuccessAt || now - Date.parse(lastSuccessAt) > 26 * 3600 * 1000,
  };
}

/** The running version: the release build's SITEKEEP_VERSION (what /api/v1/app-info reports), else apps/server/package.json. */
export function packageVersion(): string | null {
  const built = appVersion();
  if (built) return built;
  try {
    const pkg = JSON.parse(readFileSync(path.resolve(here, "../../package.json"), "utf8")) as { version?: string };
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

export async function diskOf(dir: string): Promise<AdminStatusDto["disk"]> {
  try {
    const s = await statfs(dir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (!total) return null;
    return { path: dir, totalBytes: total, freeBytes: free, usedRatio: (total - free) / total };
  } catch {
    return null;
  }
}

/** Driver, where, reachability (one cheap request, at most every 30 s) and read cache; never credentials. */
let lastPing: { at: number; ping: StoragePing } | null = null;
export async function storageStatus(storage: Storage): Promise<AdminStatusDto["storage"]> {
  if (!lastPing || Date.now() - lastPing.at > 30_000) lastPing = { at: Date.now(), ping: await storage.ping() };
  const info = storage.info();
  return {
    driver: info.driver,
    location: info.location,
    endpoint: info.endpoint ?? null,
    ok: lastPing.ping.ok,
    latencyMs: lastPing.ping.ms,
    error: lastPing.ping.error ?? null,
    cache: info.cache ? { maxBytes: info.cache.maxBytes, usedBytes: info.cache.usedBytes, entries: info.cache.entries, hits: info.cache.hits, misses: info.cache.misses } : null,
  };
}

export async function adminStatus(deps: AppDeps): Promise<AdminStatusDto> {
  let databaseOk = true;
  try {
    await deps.db.execute(sql`select 1`);
  } catch {
    databaseOk = false;
  }
  const rows = await deps.db
    .select({ status: jobs.status, n: count(), last: max(jobs.finishedAt) })
    .from(jobs)
    .groupBy(jobs.status)
    .catch(() => [] as { status: (typeof jobs.$inferSelect)["status"]; n: number; last: Date | null }[]);
  const tallies = { queued: 0, running: 0, failed: 0, done: 0, lastFailedAt: null as string | null };
  for (const r of rows) {
    if (r.status === "failed") tallies.lastFailedAt = r.last ? new Date(r.last).toISOString() : null;
    if (r.status === "queued" || r.status === "running" || r.status === "failed" || r.status === "done") tallies[r.status] = Number(r.n);
  }
  // Object storage: the data disk (database, cache, temporary copies) is the one that fills.
  const storageRoot = deps.storage.scratchDir;
  const disk = await diskOf(storageRoot);
  const storage = await storageStatus(deps.storage);
  // No status file (fresh install) is not a warning; a reported backup that failed or is older than 26 h is.
  const backup = readBackupStatus();
  const kill = killSwitchOn();
  let level: StatusLevel = "ok";
  if (!databaseOk || !storage.ok || (disk && disk.usedRatio >= 0.95)) level = "danger";
  else if ((disk && disk.usedRatio >= 0.8) || kill || tallies.failed > 0 || (backup.scheduled && (backup.stale || backup.lastError))) level = "warn";

  const live: AdminStatusDto = {
    level,
    checkedAt: new Date().toISOString(),
    app: {
      ok: true,
      version: runningRelease(),
      commit: sourceCommit(),
      node: process.version,
      uptimeSeconds: Math.round(process.uptime()),
    },
    database: { ok: databaseOk, kind: deps.dbKind ?? "bilinmiyor" },
    cpu: null,
    disk,
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
      processBytes: process.memoryUsage().rss,
    },
    jobs: tallies,
    storage,
    backup,
    privacy: { killSwitch: kill },
  };
  return statusDemoOn() ? presentationStatus(live) : live;
}

function presentationStatus(live: AdminStatusDto): AdminStatusDto {
  return {
    ...live,
    level: live.database.ok ? "ok" : "danger",
    database: { ...live.database, kind: "PostgreSQL 17" },
    cpu: { usedRatio: 0.18 },
    disk: {
      path: "/var/lib/sitekeep/storage",
      totalBytes: 500 * GiB,
      freeBytes: Math.round(390 * GiB),
      usedRatio: 0.22,
    },
    memory: {
      totalBytes: 16 * GiB,
      freeBytes: Math.round(9.4 * GiB),
      processBytes: Math.round(0.68 * GiB),
    },
    jobs: { queued: 3, running: 1, failed: 0, done: 47, lastFailedAt: null },
    backup: {
      scheduled: true,
      lastSuccessAt: lastNightBackup().toISOString(),
      lastError: null,
      nextAt: nextNightBackup().toISOString(),
    },
  };
}
