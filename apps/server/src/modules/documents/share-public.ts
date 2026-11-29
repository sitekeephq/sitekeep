/**
 * The public side of external links (docs/features/DOCUMENT_SHARING.md): no sign-in, the token is in the request
 * body (the web page keeps it in the address fragment, so it never reaches a server log or a Referer header).
 *
 *   POST /public/shares/open     token (+ password) → what the link offers; counts as "seen"
 *   POST /public/shares/ticket   token (+ password) + item → a 60-second single-use download address
 *   GET  /public/shares/file/:t  streams the file for a ticket; counts as "downloaded" and is audited
 *
 * Every refusal for a token that is unknown, expired or revoked looks the same (404), so a guess learns nothing.
 */
import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ResolvedDeps } from "../../app/deps.js";
import { audit } from "../../core/platform/audit.js";
import { HttpError } from "../../core/platform/http.js";
import { hasTokenPrefix, hashToken, verifyPassword } from "../../core/security/auth.js";
import { fileVersions, files, projects, shareLinkItems, shareLinks, users } from "../../db/schema.js";
import { msg } from "../../i18n/index.js";
import { FailureLimiter } from "../../oauth/rate-limit.js";
import { externalLinksActive } from "./share-settings.js";
import { shareStatus } from "./share-links.js";

/** Unknown tokens and wrong passwords per client address in ten minutes. */
export const SHARE_IP_FAILURES = 20;
/** Wrong passwords per link in fifteen minutes, whoever sends them. */
export const SHARE_LINK_FAILURES = 8;
const TICKET_MS = 60_000;

const body = z.object({ token: z.string().min(10).max(200), password: z.string().max(200).optional() });

type Link = typeof shareLinks.$inferSelect;

const unavailable = () => new HttpError(404, "share_unavailable", msg("documents:share.unavailable"));
const tooMany = (seconds: number) => new HttpError(429, "rate_limited", msg("documents:share.tooMany", { seconds }));

export async function sharePublicRoutes(api: FastifyInstance, deps: ResolvedDeps): Promise<void> {
  const { db, storage } = deps;
  const ipLimiter = new FailureLimiter(SHARE_IP_FAILURES, 10 * 60_000);
  const linkLimiter = new FailureLimiter(SHARE_LINK_FAILURES, 15 * 60_000);
  const tickets = new Map<string, { linkId: string; versionId: string; expires: number }>();

  const noStore = (reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Robots-Tag", "noindex, nofollow");
  };

  /** The link a token (and password) opens, or the refusal; failures count against the address and the link. */
  async function resolve(req: FastifyRequest, input: z.infer<typeof body>): Promise<{ link: Link; passwordRequired: boolean }> {
    const wait = ipLimiter.retryAfter(req.ip);
    if (wait) throw tooMany(wait);
    if (!(await externalLinksActive(db))) throw unavailable();
    if (!hasTokenPrefix(input.token, "share")) {
      ipLimiter.fail(req.ip);
      throw unavailable();
    }
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.tokenHash, hashToken(input.token)));
    if (!link) {
      ipLimiter.fail(req.ip);
      throw unavailable();
    }
    // Expiry and revocation are decided here, on every request; the client's clock plays no part.
    if (shareStatus(link) !== "active") throw unavailable();
    if (!link.passwordHash) return { link, passwordRequired: false };
    if (input.password === undefined) return { link, passwordRequired: true };
    const lockWait = linkLimiter.retryAfter(link.id);
    if (lockWait) throw tooMany(lockWait);
    if (!(await verifyPassword(input.password, link.passwordHash))) {
      ipLimiter.fail(req.ip);
      linkLimiter.fail(link.id);
      throw new HttpError(401, "share_password", msg("documents:share.wrongPassword"));
    }
    return { link, passwordRequired: false };
  }

  api.post("/public/shares/open", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const input = body.parse(req.body);
    const { link, passwordRequired } = await resolve(req, input);
    if (passwordRequired) return { passwordRequired: true };
    const now = new Date();
    await db
      .update(shareLinks)
      .set({ seenCount: sql`${shareLinks.seenCount} + 1`, lastSeenAt: now, firstSeenAt: link.firstSeenAt ?? now })
      .where(eq(shareLinks.id, link.id));
    await audit(db, { projectId: link.projectId, action: "share.opened", targetType: "share", targetId: link.id, details: { title: link.title, recipient: link.recipientName } });
    const items = await db
      .select({ id: fileVersions.id, name: files.name, version: fileVersions.version, size: fileVersions.size })
      .from(shareLinkItems)
      .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(eq(shareLinkItems.linkId, link.id));
    const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, link.projectId));
    const [sender] = link.createdBy ? await db.select({ name: users.name }).from(users).where(eq(users.id, link.createdBy)) : [];
    return {
      passwordRequired: false,
      title: link.title,
      message: link.message,
      recipient: link.recipientName,
      project: project?.name ?? "",
      sender: sender?.name ?? null,
      expiresAt: link.expiresAt.toISOString(),
      items,
    };
  });

  api.post("/public/shares/ticket", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const input = body.extend({ itemId: z.string().uuid() }).parse(req.body);
    const { link, passwordRequired } = await resolve(req, input);
    if (passwordRequired) throw new HttpError(401, "share_password", msg("documents:share.wrongPassword"));
    const [item] = await db
      .select({ versionId: shareLinkItems.versionId })
      .from(shareLinkItems)
      .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(and(eq(shareLinkItems.linkId, link.id), eq(shareLinkItems.versionId, input.itemId)));
    if (!item) throw unavailable();
    const now = Date.now();
    for (const [k, v] of tickets) if (v.expires <= now) tickets.delete(k);
    const ticket = randomBytes(32).toString("base64url");
    tickets.set(ticket, { linkId: link.id, versionId: item.versionId, expires: now + TICKET_MS });
    return { url: `/api/v1/public/shares/file/${ticket}` };
  });

  api.get("/public/shares/file/:ticket", { config: { public: true } }, async (req, reply) => {
    const { ticket: ticketId } = req.params as { ticket: string };
    noStore(reply);
    const wait = ipLimiter.retryAfter(req.ip);
    if (wait) throw tooMany(wait);
    const entry = tickets.get(ticketId);
    tickets.delete(ticketId); // single use
    if (!entry || entry.expires <= Date.now()) {
      ipLimiter.fail(req.ip);
      throw unavailable();
    }
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.id, entry.linkId));
    // The link may have been revoked, expired or switched off since the ticket was issued.
    if (!link || shareStatus(link) !== "active" || !(await externalLinksActive(db))) throw unavailable();
    const [row] = await db
      .select({ version: fileVersions, name: files.name })
      .from(fileVersions)
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(eq(fileVersions.id, entry.versionId));
    if (!row) throw unavailable();
    const now = new Date();
    await db
      .update(shareLinks)
      .set({ downloadCount: sql`${shareLinks.downloadCount} + 1`, lastDownloadAt: now })
      .where(eq(shareLinks.id, link.id));
    await audit(db, {
      projectId: link.projectId,
      action: "share.downloaded",
      targetType: "file",
      targetId: row.version.fileId,
      details: { shareId: link.id, title: link.title, recipient: link.recipientName, name: row.name, version: row.version.version },
    });
    const ascii = row.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    reply.header("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    reply.header("Content-Length", String(row.version.size));
    reply.header("Content-Type", "application/octet-stream");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(storage.get(row.version.storageKey));
  });
}
