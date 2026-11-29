import { currentLanguage } from "../../i18n";
import { noteAnswer, queueFailedWrite } from "../../offline/queue";
import { friendlyMessage, friendlyNetworkMessage } from "../lib/friendly-error";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
    /** The server's own text when `message` was replaced by a plain sentence (#207 §5). */
    readonly technical?: string,
  ) {
    super(message);
  }
}

/** No answer at all (offline, blocked): the plain sentence, with the browser's text kept for support. */
export class NetworkError extends Error {
  constructor(readonly technical: string) {
    super(friendlyNetworkMessage(technical));
  }
}

export type RequestOptions = {
  signal?: AbortSignal;
  /** Idempotency-Key header: the server answers a repeated write with the first answer (offline queue). */
  idempotencyKey?: string;
};

export async function request<T>(
  method: string,
  url: string,
  body?: unknown,
  options: RequestOptions | AbortSignal = {},
): Promise<T> {
  const signal = options instanceof AbortSignal ? options : options.signal;
  const idempotencyKey = options instanceof AbortSignal ? undefined : options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(`/api/v1${url}`, {
      method,
      credentials: "same-origin",
      // The server answers in this language where it can (error messages, docs/architecture/i18n.md).
      headers: {
        "accept-language": currentLanguage(),
        // Wins over the profile and the browser on the server (requestLanguage).
        "x-sitekeep-language": currentLanguage(),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    // No connection: a create or update of an issue or a form waits in the offline queue
    // (offline/queue.ts); the caller learns it was kept on this device.
    if (!signal?.aborted && !idempotencyKey) {
      const queued = await queueFailedWrite(method, url, body).catch(() => null);
      if (queued) throw queued;
    }
    if (signal?.aborted || (e as Error).name === "AbortError") throw e;
    throw new NetworkError((e as Error).message ?? String(e));
  }
  const text = await response.text();
  const data = text ? safeJson(text) : null;
  if (!response.ok && !(response.status === 400 && method === "POST" && url.endsWith("/files"))) {
    const raw = (data as { message?: string } | null)?.message ?? `HTTP ${response.status}`;
    const message = friendlyMessage(response.status, raw);
    if (response.status === 401 && !url.startsWith("/auth/")) {
      window.dispatchEvent(new Event("cde:unauthorized"));
    }
    throw new ApiError(response.status, message, data, message === raw ? undefined : raw);
  }
  noteAnswer(method, url, data);
  return data as T;
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const get = <T>(url: string, options?: RequestOptions) => request<T>("GET", url, undefined, options);
export const post = <T>(url: string, body?: unknown, options?: RequestOptions) =>
  request<T>("POST", url, body ?? {}, options);
export const put = <T>(url: string, body: unknown, options?: RequestOptions) =>
  request<T>("PUT", url, body, options);
export const patch = <T>(url: string, body: unknown, options?: RequestOptions) =>
  request<T>("PATCH", url, body, options);
export const del = <T>(url: string, options?: RequestOptions) =>
  request<T>("DELETE", url, undefined, options);

/** "?a=1&b=2" from the set values ("" when none). */
export const qs = (o: Record<string, string | null | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};
