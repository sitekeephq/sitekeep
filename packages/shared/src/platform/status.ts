/** GET /admin/status — Yönetim → Sistem Durumu (docs/onprem/monitoring.md). */

export type StatusLevel = "ok" | "warn" | "danger";

export interface AdminStatusDto {
  level: StatusLevel;
  checkedAt: string;
  /**
   * `version`: the running release (SITEKEEP_VERSION), null for a development build — the same rule
   * as Yönetim → Yeni Sürümler (#206: one presentation). `commit`: the build's commit when known.
   */
  app: { ok: boolean; version: string | null; commit: string | null; node: string; uptimeSeconds: number };
  database: { ok: boolean; kind: string };
  cpu: { usedRatio: number } | null;
  disk: { path: string; totalBytes: number; freeBytes: number; usedRatio: number } | null;
  memory: { totalBytes: number; freeBytes: number; processBytes: number };
  /** `lastFailedAt`: when the most recent failed job finished (null without any), so new failures stand out. */
  jobs: { queued: number; running: number; failed: number; done: number; lastFailedAt: string | null };
  /** File storage (docs/onprem/object-storage.md): local disk or a bucket, its reachability and read cache. */
  storage: {
    driver: "local" | "s3" | "gcs";
    location: string;
    endpoint: string | null;
    ok: boolean;
    latencyMs: number;
    error: string | null;
    cache: { maxBytes: number; usedBytes: number; entries: number; hits: number; misses: number } | null;
  };
  backup: {
    scheduled: boolean;
    lastSuccessAt: string | null;
    lastError: string | null;
    nextAt: string | null;
    /** "host": the server's own nightly dump reports through the status file (deploy/backup-db.sh); copies and actions are not managed here. */
    source?: "host" | null;
    /** Nightly dumps kept, as the status file reports. */
    copies?: number | null;
    /** When it runs, as the status file states it ("02:30 UTC"). */
    schedule?: string | null;
    /** The last success is older than 26 hours. */
    stale?: boolean;
  };
  privacy: { killSwitch: boolean };
}

/** One group of failed background jobs: same kind and same error text (GET /admin/failed-jobs/groups). */
export interface FailedJobGroupDto {
  kind: string;
  /** The stored error (the group key, sent back to select the group). */
  error: string;
  /** The error as people read it: errors stored before they were made readable (a WebAssembly exception's "[object …]") are replaced. */
  message: string;
  count: number;
  lastFinishedAt: string | null;
  /** The kind can be run again (not every kind is safe to repeat). */
  retryable: boolean;
}

/** One failed job (GET /admin/failed-jobs). */
export interface FailedJobDto {
  id: string;
  kind: string;
  error: string;
  /** Readable text of `error` (see FailedJobGroupDto.message). */
  message: string;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
  project: { id: string; code: string; name: string } | null;
  file: { id: string; name: string; versionId: string; version: number } | null;
  retryable: boolean;
}

export interface FailedJobPageDto {
  total: number;
  page: number;
  pageSize: number;
  items: FailedJobDto[];
}

/** Which failed jobs an action covers: listed ids, or a whole group (kind + error). */
export type FailedJobSelector = { ids: string[] } | { kind: string; error: string };

export interface FailedJobRetryResultDto {
  queued: number;
  /** Not queued: kind not repeatable, file or version gone, or already converted/running. */
  skipped: number;
}
