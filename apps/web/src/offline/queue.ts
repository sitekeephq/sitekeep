/**
 * Offline queue (#207 "Offline and mobile"). When a create or update of an issue or a form cannot
 * reach the server (no connection), shared/api/client.ts hands it here: it is stored in IndexedDB
 * (store.ts, photos as Blobs) and the caller gets an OfflineQueuedError ("saved on this device, it
 * will be sent when the connection returns"). When the browser is online again the queue is sent
 * in order, each write with its Idempotency-Key, so a write that did arrive before the connection
 * dropped is not made twice (apps/server/src/core/platform/idempotency.ts).
 *
 * Conflicts: an issue edit carries the version it was made on (expectedUpdatedAt). If someone else
 * changed the issue meanwhile the server answers 409 with its version; the write waits on the sync
 * screen (SyncPage) with a notice: keep mine (send it over theirs) or take theirs (drop mine).
 *
 * Only these writes are queued (others fail as before, the user retries when online):
 *   POST  /projects/:pid/issues                    new issue
 *   PATCH /projects/:pid/issues/:iid               issue edit (status, assignee, fields)
 *   POST  /projects/:pid/issues/:iid/comments      issue comment
 *   POST  /projects/:pid/issues/:iid/attachments   issue photo
 *   PATCH /projects/:pid/forms/:fid                form values (Field module)
 *   POST  /projects/:pid/forms/:fid/submit         form submit (Field module)
 *   POST  /projects/:pid/forms/:fid/attachments    form photo (Field module)
 *
 * The queue belongs to the signed-in user: it is cleared on sign-out and when an administrator
 * turns offline mode off (register.ts); writes of another user on this browser are removed when a
 * different user signs in.
 */
import { currentLanguage, i18n } from "../i18n";
import { allWrites, clearWrites, deleteWrite, idbAvailable, putWrite, type QueuedBody, type QueuedWrite } from "./store";

export type { QueuedWrite } from "./store";

const RULES: { method: string; re: RegExp; kind: string }[] = [
  { method: "POST", re: /^\/projects\/([^/]+)\/issues$/, kind: "issue.create" },
  { method: "PATCH", re: /^\/projects\/([^/]+)\/issues\/[^/]+$/, kind: "issue.update" },
  { method: "POST", re: /^\/projects\/([^/]+)\/issues\/[^/]+\/comments$/, kind: "issue.comment" },
  { method: "POST", re: /^\/projects\/([^/]+)\/issues\/[^/]+\/attachments$/, kind: "issue.photo" },
  { method: "PATCH", re: /^\/projects\/([^/]+)\/forms\/[^/]+$/, kind: "form.update" },
  { method: "POST", re: /^\/projects\/([^/]+)\/forms\/[^/]+\/submit$/, kind: "form.submit" },
  { method: "POST", re: /^\/projects\/([^/]+)\/forms\/[^/]+\/attachments$/, kind: "form.photo" },
];

/** Thrown to the caller of a write that was queued instead of sent. */
export class OfflineQueuedError extends Error {
  readonly status = 0;
  readonly queued = true;
  constructor(readonly item: QueuedWrite) {
    super(i18n.t("shell:offline.queuedMessage"));
  }
}

export function isQueuedOffline(e: unknown): e is OfflineQueuedError {
  return !!e && typeof e === "object" && (e as { queued?: unknown }).queued === true;
}

let userId: string | null = null;
let enabled = false;
const listeners = new Set<() => void>();

function changed() {
  for (const l of listeners) l();
  try {
    window.dispatchEvent(new Event("sitekeep:offline-queue"));
  } catch {
    /* no window (tests) */
  }
}

export function subscribeQueue(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Who is signed in (auth.tsx); null on sign-out. Another user's queued writes are dropped. */
export async function setQueueUser(id: string | null): Promise<void> {
  userId = id;
  if (!id || !idbAvailable()) return;
  const mine = await allWrites().catch(() => []);
  for (const w of mine) if (w.userId !== id) await deleteWrite(w.id).catch(() => undefined);
  changed();
  void syncQueue();
}

/** Offline mode on (register.ts, from the administrator's setting). */
export function setQueueEnabled(on: boolean): void {
  enabled = on;
}

export function queueEnabled(): boolean {
  return enabled && userId !== null && idbAvailable();
}

/** The current user's queued writes, oldest first. */
export async function queuedWrites(): Promise<QueuedWrite[]> {
  if (!userId) return [];
  return (await allWrites().catch(() => [])).filter((w) => w.userId === userId);
}

export async function clearQueue(): Promise<void> {
  await clearWrites();
  changed();
}

/** Versions of issues seen from the server: an offline edit sends the one it was made on. */
const versions = new Map<string, string>();

function noteVersion(url: string, row: unknown) {
  if (row && typeof row === "object" && typeof (row as { updatedAt?: unknown }).updatedAt === "string") {
    versions.set(url, (row as { updatedAt: string }).updatedAt);
  }
}

/** Called by the API client with every JSON answer: remembers the issues' versions. */
export function noteAnswer(method: string, url: string, data: unknown): void {
  const path = url.split("?")[0]!;
  if (/^\/projects\/[^/]+\/issues$/.test(path) && method === "GET" && Array.isArray(data)) {
    for (const row of data) if (row && typeof (row as { id?: unknown }).id === "string") noteVersion(`${path}/${(row as { id: string }).id}`, row);
  } else if (/^\/projects\/[^/]+\/issues\/[^/]+$/.test(path)) noteVersion(path, data);
  else if (/^\/projects\/[^/]+\/issues$/.test(path) && method === "POST" && data && typeof (data as { id?: unknown }).id === "string") {
    noteVersion(`${path}/${(data as { id: string }).id}`, data);
  }
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function toBody(body: unknown): QueuedBody {
  if (body === undefined) return { kind: "none" };
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const entries: { name: string; value: string | Blob; fileName?: string }[] = [];
    body.forEach((value, name) => {
      entries.push(typeof value === "string" ? { name, value } : { name, value, fileName: (value as File).name || undefined });
    });
    return { kind: "form", entries };
  }
  return { kind: "json", value: body };
}

function labelOf(kind: string, body: unknown): string {
  const b = (body ?? {}) as Record<string, unknown>;
  const text = [b.title, b.body, b.comment, b.status].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  if (text) return text.slice(0, 120);
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const f = body.get("file");
    if (f && typeof f !== "string") return (f as File).name || kind;
  }
  return "";
}

/**
 * A write that failed for want of a connection: stored and an OfflineQueuedError returned for the
 * caller to throw, or null when it cannot be queued (another route, offline mode off, signed out).
 */
export async function queueFailedWrite(method: string, url: string, body: unknown): Promise<OfflineQueuedError | null> {
  if (!queueEnabled()) return null;
  const path = url.split("?")[0]!;
  const rule = RULES.find((r) => r.method === method && r.re.test(path));
  if (!rule) return null;
  let value = body;
  // The version this edit was made on: a conflict is noticed instead of overwriting someone's change.
  if (rule.kind === "issue.update" && body && typeof body === "object" && !(body instanceof FormData)) {
    const seen = versions.get(path);
    if (seen && !("expectedUpdatedAt" in (body as object))) value = { ...(body as object), expectedUpdatedAt: seen };
  }
  const item: QueuedWrite = {
    id: newId(),
    userId: userId!,
    createdAt: new Date().toISOString(),
    method: method as QueuedWrite["method"],
    url,
    body: toBody(value),
    kind: rule.kind,
    label: labelOf(rule.kind, body),
    projectId: rule.re.exec(path)?.[1] ?? null,
    status: "pending",
    attempts: 0,
  };
  try {
    await putWrite(item);
  } catch {
    return null; // storage refused (private mode, quota): the caller sees the network error
  }
  changed();
  return new OfflineQueuedError(item);
}

function requestInit(w: QueuedWrite): RequestInit {
  const headers: Record<string, string> = {
    "accept-language": currentLanguage(),
    "x-sitekeep-language": currentLanguage(),
    "idempotency-key": w.id,
  };
  let body: BodyInit | undefined;
  if (w.body.kind === "json") {
    headers["content-type"] = "application/json";
    body = JSON.stringify(w.body.value);
  } else if (w.body.kind === "form") {
    const fd = new FormData();
    for (const e of w.body.entries) {
      if (typeof e.value === "string") fd.append(e.name, e.value);
      else fd.append(e.name, e.value, e.fileName);
    }
    body = fd;
  }
  return { method: w.method, credentials: "same-origin", headers, body };
}

export interface SyncResult {
  sent: number;
  failed: number;
  conflicts: number;
  /** Stopped because the server could not be reached (still offline). */
  offline: boolean;
}

let running: Promise<SyncResult> | null = null;

/** Sends the pending writes in order; one run at a time. */
export function syncQueue(): Promise<SyncResult> {
  if (!running) running = run().finally(() => (running = null));
  return running;
}

async function run(): Promise<SyncResult> {
  const result: SyncResult = { sent: 0, failed: 0, conflicts: 0, offline: false };
  if (!userId || !idbAvailable()) return result;
  for (const w of await queuedWrites()) {
    if (w.status !== "pending") continue;
    let res: Response;
    try {
      res = await fetch(`/api/v1${w.url}`, requestInit(w));
    } catch {
      result.offline = true;
      break;
    }
    const text = await res.text().catch(() => "");
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.ok) {
      await deleteWrite(w.id);
      noteAnswer(w.method, w.url, data);
      result.sent++;
      changed();
      continue;
    }
    // The session ended (or a proxy says so): wait for the user to sign in again.
    if (res.status === 401) break;
    // Still being handled from an earlier attempt, or the server is struggling: try again later.
    if (res.status >= 500 || (res.status === 409 && (data as { error?: string } | null)?.error === "idempotency_in_progress")) {
      await putWrite({ ...w, attempts: w.attempts + 1, lastError: (data as { message?: string } | null)?.message ?? `HTTP ${res.status}` });
      changed();
      break;
    }
    const message = (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
    const current = (data as { details?: { current?: unknown }; current?: unknown } | null)?.details?.current ?? (data as { current?: unknown } | null)?.current;
    if (res.status === 409 && current) {
      await putWrite({ ...w, status: "conflict", attempts: w.attempts + 1, lastError: message, conflict: current });
      result.conflicts++;
    } else {
      await putWrite({ ...w, status: "error", attempts: w.attempts + 1, lastError: message });
      result.failed++;
    }
    changed();
  }
  if (result.sent || result.failed || result.conflicts) {
    try {
      window.dispatchEvent(new CustomEvent("sitekeep:offline-synced", { detail: result }));
    } catch {
      /* no window */
    }
  }
  return result;
}

/** Sends a failed write again (after the user fixed the cause, e.g. was re-added to the project). */
export async function retryWrite(id: string): Promise<void> {
  const w = (await queuedWrites()).find((x) => x.id === id);
  if (!w) return;
  await putWrite({ ...w, status: "pending" });
  changed();
  await syncQueue();
}

export async function discardWrite(id: string): Promise<void> {
  await deleteWrite(id);
  changed();
}

/**
 * A conflict: "mine" sends the edit over the server's version (without the version check),
 * "theirs" drops the edit and keeps the server's version.
 */
export async function resolveConflict(id: string, choice: "mine" | "theirs"): Promise<void> {
  const w = (await queuedWrites()).find((x) => x.id === id);
  if (!w) return;
  if (choice === "theirs") return discardWrite(id);
  const body = w.body.kind === "json" && w.body.value && typeof w.body.value === "object" ? { ...(w.body.value as Record<string, unknown>) } : null;
  if (body) delete body.expectedUpdatedAt;
  // A new key: the first attempt's 409 answer is stored under the old one.
  await deleteWrite(w.id);
  await putWrite({ ...w, id: newId(), body: body ? { kind: "json", value: body } : w.body, status: "pending", conflict: undefined, lastError: undefined });
  changed();
  await syncQueue();
}

let started = false;

/** Sends the queue when the connection returns, and every 30 s while writes wait (main shell). */
export function startQueueSync(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("online", () => void syncQueue());
  window.setInterval(() => {
    if (navigator.onLine && userId) void syncQueue();
  }, 30_000);
}
