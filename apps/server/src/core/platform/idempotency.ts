/**
 * Idempotency-Key header on every write of the API (/api/v1, modules' routes included).
 *
 * The web app's offline queue (apps/web/src/offline) sends each queued create or update with a key and
 * replays it when the connection returns. If the first attempt did reach the server and only the answer
 * was lost, the replay must not create a second issue or form: the first answer is stored per user and
 * key for a day and sent again (header `idempotent-replayed: true`).
 *
 *   same key, same method and path, answered      → the stored status and body
 *   same key, first request still running         → 409 idempotency_in_progress (the client retries later)
 *   same key, another method or path              → 422 idempotency_key_reused
 *   5xx answers and streamed bodies are not kept: the key is released and a retry runs again.
 *
 * Requests without the header, reads and anonymous requests are untouched.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "../../db/index.js";
import { idempotencyKeys } from "../../db/schema.js";
import { msg } from "../../i18n/index.js";
import { HttpError } from "./http.js";

export const IDEMPOTENCY_HEADER = "idempotency-key";
const KEY_RE = /^[A-Za-z0-9._:-]{8,200}$/;
const KEEP_MS = 24 * 3600_000;
/** A first request older than this without an answer is taken as lost (server restart). */
const STALE_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 3600_000;
/** Bodies larger than this are not kept (the key is released). */
const MAX_BODY = 1_000_000;
const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const pending = new WeakMap<FastifyRequest, { userId: string; key: string }>();

export function registerIdempotency(api: FastifyInstance, db: Db): void {
  let lastSweep = 0;

  api.addHook("preHandler", async (req, reply) => {
    const raw = req.headers[IDEMPOTENCY_HEADER];
    if (raw === undefined || !WRITE.has(req.method) || !req.user) return;
    const key = String(Array.isArray(raw) ? raw[0] : raw).trim();
    if (!KEY_RE.test(key)) throw new HttpError(400, "bad_request", msg("errors:idempotencyKeyInvalid"));
    const userId = req.user.id;

    if (Date.now() - lastSweep > SWEEP_EVERY_MS) {
      lastSweep = Date.now();
      await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, new Date(Date.now() - KEEP_MS))).catch(() => undefined);
    }

    const inserted = await db
      .insert(idempotencyKeys)
      .values({ userId, key, method: req.method, path: req.url })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (inserted.length) {
      pending.set(req, { userId, key });
      return;
    }
    const [row] = await db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
    if (!row) throw new HttpError(409, "idempotency_in_progress", msg("errors:idempotencyInProgress"));
    if (row.method !== req.method || row.path !== req.url) {
      throw new HttpError(422, "idempotency_key_reused", msg("errors:idempotencyKeyReused"));
    }
    if (row.statusCode === null) {
      if (Date.now() - row.createdAt.getTime() < STALE_MS) {
        throw new HttpError(409, "idempotency_in_progress", msg("errors:idempotencyInProgress"));
      }
      // The first attempt never answered (restart): this one runs instead.
      await db
        .update(idempotencyKeys)
        .set({ createdAt: new Date() })
        .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
      pending.set(req, { userId, key });
      return;
    }
    reply.code(row.statusCode).header("idempotent-replayed", "true");
    if (row.contentType) reply.header("content-type", row.contentType);
    return reply.send(row.body ?? "");
  });

  api.addHook("onSend", async (req, reply, payload) => {
    const p = pending.get(req);
    if (!p) return payload;
    pending.delete(req);
    const where = and(eq(idempotencyKeys.userId, p.userId), eq(idempotencyKeys.key, p.key));
    const contentType = reply.getHeader("content-type");
    const textual = contentType === undefined || /json|text/i.test(String(contentType));
    const body = !textual ? null : typeof payload === "string" ? payload : Buffer.isBuffer(payload) ? payload.toString("utf8") : null;
    if (reply.statusCode >= 500 || body === null || body.length > MAX_BODY) {
      await db.delete(idempotencyKeys).where(where).catch(() => undefined);
      return payload;
    }
    await db
      .update(idempotencyKeys)
      .set({ statusCode: reply.statusCode, contentType: contentType === undefined ? null : String(contentType), body })
      .where(where)
      .catch(() => undefined);
    return payload;
  });
}
