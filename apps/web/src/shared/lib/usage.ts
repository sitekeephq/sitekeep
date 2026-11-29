/**
 * Self-hosted usage count (#207 §11): which pages are opened and where people leave, as page patterns
 * ("projects/:id/issues"), sent to this server only and only while Gizlilik Merkezi → Kullanım Ölçümü is
 * on. No ids, no search text, no user: the server stores daily totals per pattern.
 */
import { get } from "../api/client";

/** "/projects/3f2a…/issues/9c1d…?q=x" → "projects/:id/issues/:id". Segments with a digit are ids. */
export function pagePattern(pathname: string): string {
  const parts = pathname
    .split(/[?#]/)[0]!
    .split("/")
    .filter(Boolean)
    .slice(0, 6)
    .map((s) => (/[0-9]/.test(s) || !/^[a-z-]+$/.test(s) ? ":id" : s));
  if (!parts.length) return "home";
  return parts[0] === ":id" ? "home" : parts.join("/");
}

let enabled: boolean | null = null;
let current: string | null = null;
let views: Record<string, number> = {};
let timer: ReturnType<typeof setInterval> | null = null;

function pending(): boolean {
  return Object.keys(views).length > 0;
}

function flush(exit: string | null) {
  if (!enabled || (!pending() && !exit)) return;
  const body = { views, exits: exit ? { [exit]: 1 } : {} };
  views = {};
  // keepalive: the request outlives the page that is closing.
  void fetch("/api/v1/usage", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

/** Once after sign-in: asks the server whether to count at all. */
export async function startUsage(): Promise<void> {
  if (enabled !== null) return;
  enabled = await get<{ on: boolean }>("/usage/enabled").then((r) => r.on, () => false);
  if (!enabled) {
    views = {};
    return;
  }
  timer = setInterval(() => flush(null), 60_000);
  window.addEventListener("pagehide", () => flush(current));
  // Phones often never fire pagehide: send what is counted when the app goes to the background.
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush(null));
}

/** A page was shown (route change). */
export function countView(pathname: string): void {
  current = pagePattern(pathname);
  // Counted until the server answers; dropped when counting is off.
  if (enabled === false) return;
  views[current] = (views[current] ?? 0) + 1;
}

/** Tests. */
export function resetUsage() {
  enabled = null;
  current = null;
  views = {};
  if (timer) clearInterval(timer);
  timer = null;
}
