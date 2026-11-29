/**
 * Installable app and offline mode (#207 "Offline and mobile").
 *
 *   public/manifest.webmanifest  name, icons, start page: "Add to Home Screen" on phones
 *   public/sw.js                 service worker: the app shell and its scripts; this user's API
 *                                answers, used only when offline
 *   offline/queue.ts             writes made without a connection, sent when it returns
 *   offline/SyncPage.tsx         what waits, what failed, conflicts (top bar indicator links there)
 *
 * After sign-in the app asks GET /offline/settings. On: the service worker is registered and the
 * queue works. Off (Administration → Privacy): the service worker is unregistered and its caches and
 * the queue are removed. Sign-out removes the caches and the queue as well, so nothing of this user
 * stays on a shared device; an ended session removes the caches (the queue waits for the same user).
 */
import { get } from "../shared/api/client";
import { clearQueue, setQueueEnabled, setQueueUser, startQueueSync } from "./queue";

function swSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof window !== "undefined" && window.isSecureContext;
}

/** Deletes the service worker's caches (and asks a running worker to drop its own). */
async function clearCaches(): Promise<void> {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: "clear" });
  } catch {
    /* no worker */
  }
  try {
    if (typeof caches !== "undefined") for (const key of await caches.keys()) if (key.startsWith("sitekeep-")) await caches.delete(key);
  } catch {
    /* storage blocked */
  }
}

async function unregister(): Promise<void> {
  if (!swSupported()) return;
  try {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
  } catch {
    /* nothing registered */
  }
}

/** Removes everything offline mode keeps on this browser. */
export async function clearOfflineData(): Promise<void> {
  await Promise.all([clearCaches(), clearQueue().catch(() => undefined)]);
}

/** A user is signed in: offline mode follows the administrator's setting. */
export async function startOffline(userId: string): Promise<void> {
  let on = true;
  try {
    on = (await get<{ enabled: boolean }>("/offline/settings")).enabled;
  } catch {
    // The server cannot be asked (offline start): keep what is installed.
    on = true;
  }
  setQueueEnabled(on);
  if (!on) {
    await setQueueUser(null);
    await clearOfflineData();
    await unregister();
    return;
  }
  await setQueueUser(userId);
  startQueueSync();
  if (!swSupported() || import.meta.env.DEV) return;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    // The worker keeps this user's API answers for offline use; another user's are deleted first.
    const reg = await navigator.serviceWorker.ready;
    reg.active?.postMessage({ type: "user", id: userId });
  } catch {
    /* refused (private mode, policy): the app works online as before */
  }
}

/** Sign-out (or the session ended and the user is shown the sign-in page). */
export async function stopOffline(options: { clear: boolean }): Promise<void> {
  await setQueueUser(null);
  if (options.clear) await clearOfflineData();
  else await clearCaches();
}
