/**
 * The offline queue's storage: one IndexedDB database on this browser ("sitekeep-offline"), one
 * record per queued write. Photos and files are stored as Blobs inside the record. Nothing else is
 * kept here (no API answers). See queue.ts.
 */

export type QueuedBody =
  | { kind: "none" }
  | { kind: "json"; value: unknown }
  | { kind: "form"; entries: { name: string; value: string | Blob; fileName?: string }[] };

export type QueuedStatus = "pending" | "error" | "conflict";

export interface QueuedWrite {
  /** Also the Idempotency-Key sent with every attempt. */
  id: string;
  /** The signed-in user who made it: replayed only for them, removed when another user signs in. */
  userId: string;
  createdAt: string;
  method: "POST" | "PATCH" | "PUT";
  /** Path under /api/v1. */
  url: string;
  body: QueuedBody;
  /** What it is, for the sync screen ("issue.create", "form.update", …). */
  kind: string;
  /** A short human text (the issue title, the form number). */
  label: string;
  projectId: string | null;
  status: QueuedStatus;
  attempts: number;
  lastError?: string;
  /** 409 from the server: its current version of the record. */
  conflict?: unknown;
}

const DB_NAME = "sitekeep-offline";
const STORE = "queue";

let opening: Promise<IDBDatabase> | null = null;

export function idbAvailable(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

function open(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab deleting the database (sign-out there) closes this connection.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        opening = null;
        reject(req.error ?? new Error("IndexedDB unavailable"));
      };
      req.onblocked = () => undefined;
    });
  }
  return opening;
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function putWrite(item: QueuedWrite): Promise<void> {
  await tx("readwrite", (s) => s.put(item));
}

export async function deleteWrite(id: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(id));
}

export async function allWrites(): Promise<QueuedWrite[]> {
  if (!idbAvailable()) return [];
  const rows = ((await tx<QueuedWrite[]>("readonly", (s) => s.getAll() as IDBRequest<QueuedWrite[]>)) ?? []) as QueuedWrite[];
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Removes every queued write (and its photos): sign-out, offline mode turned off. */
export async function clearWrites(): Promise<void> {
  if (!idbAvailable()) return;
  await tx("readwrite", (s) => s.clear()).catch(() => undefined);
}
