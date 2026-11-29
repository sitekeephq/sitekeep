/**
 * The public side of external links (docs/features/DOCUMENT_SHARING.md): no sign-in, the token is in the request
 * body (the web page keeps it in the address fragment, so it never reaches a server log or a Referer header).
 *
 *   POST /public/shares/open     token (+ password) → what the link offers; counts as "seen"
 *   POST /public/shares/ticket   token (+ password) + item → a 60-second single-use download address
 *   GET  /public/shares/file/:t  streams the file for a ticket; counts as "downloaded" and is audited
 *
 * Every refusal for a token that is unknown, expired or revoked, or whose creator has since been deactivated,
 * looks the same (404), so a guess learns nothing. A file that is gone from the storage answers 410 and is not
 * counted as downloaded.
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
import { FolderTree } from "../../core/security/access.js";
import { memberPrincipal } from "../../core/security/security-classes.js";

/** Unknown tokens and wrong passwords per client address in ten minutes. */
export const SHARE_IP_FAILURES = 20;
/**
 * Wrong passwords per link from one client address in fifteen minutes. Counted per address and link (not per
 * link alone), so someone guessing cannot lock the real recipient out of the link; the per-address limit above
 * still caps how many links one address can try.
 */
export const SHARE_LINK_FAILURES = 8;
const TICKET_MS = 60_000;

const body = z.object({ token: z.string().min(10).max(200), password: z.string().max(200).optional() });

type Link = typeof shareLinks.$inferSelect;

const unavailable = () => new HttpError(404, "share_unavailable", msg("documents:share.unavailable"));
const fileGone = () => new HttpError(410, "share_file_missing", msg("documents:share.fileMissing"));
const tooMany = (seconds: number) => new HttpError(429, "rate_limited", msg("documents:share.tooMany", { seconds }));

export async function sharePublicRoutes(api: FastifyInstance, deps: ResolvedDeps): Promise<void> {
  const { db, storage } = deps;
  const ipLimiter = new FailureLimiter(SHARE_IP_FAILURES, 10 * 60_000);
  const linkLimiter = new FailureLimiter(SHARE_LINK_FAILURES, 15 * 60_000);
  const tickets = new Map<string, { linkId: string; versionId: string; expires: number }>();

  /** A link only works while the person who made it is still an active user (deactivated or deleted: refused). */
  async function creatorActive(link: Link): Promise<boolean> {
    if (!link.createdBy) return false;
    const [creator] = await db.select({ disabled: users.disabled }).from(users).where(eq(users.id, link.createdBy));
    return !!creator && !creator.disabled;
  }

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
    if (shareStatus(link) !== "active" || !(await creatorActive(link))) throw unavailable();
    if (!link.passwordHash) return { link, passwordRequired: false };
    if (input.password === undefined) return { link, passwordRequired: true };
    const linkKey = `${req.ip}|${link.id}`;
    const lockWait = linkLimiter.retryAfter(linkKey);
    if (lockWait) throw tooMany(lockWait);
    if (!(await verifyPassword(input.password, link.passwordHash))) {
      ipLimiter.fail(req.ip);
      linkLimiter.fail(linkKey);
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
      .select({ versionId: shareLinkItems.versionId, storageKey: fileVersions.storageKey })
      .from(shareLinkItems)
      .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(and(eq(shareLinkItems.linkId, link.id), eq(shareLinkItems.versionId, input.itemId)));
    if (!item) throw unavailable();
    // Checked here too, so the page shows the message instead of the browser opening an error document.
    if (!(await storage.exists(item.storageKey))) throw fileGone();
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
    if (!link || shareStatus(link) !== "active" || !(await creatorActive(link)) || !(await externalLinksActive(db))) throw unavailable();
    const [row] = await db
      .select({ version: fileVersions, name: files.name, folderId: files.folderId, securityClass: files.securityClass })
      .from(fileVersions)
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(eq(fileVersions.id, entry.versionId));
    if (!row) throw unavailable();
    // The stored bytes are gone (storage restored from an older backup, a bucket cleaned by hand …): say so
    // plainly instead of sending a broken download, and do not count it as downloaded.
    if (!(await storage.exists(row.version.storageKey))) {
      req.log.warn({ shareId: link.id, versionId: row.version.id }, "shared file is missing from the storage");
      throw fileGone();
    }
    // Security class (#279), checked again at download: the file may have been raised since the link
    // was made. A class that limits sharing serves the link only while its maker is still allowed.
    const tree = await FolderTree.load(db, link.projectId);
    const maker = link.createdBy ? await memberPrincipal(db, link.projectId, link.createdBy) : null;
    if (!tree.byId.has(row.folderId) || (tree.fileClass(row).restrictShare && (!maker || tree.fileRestricted(maker, row, "restrictShare")))) {
      await audit(db, {
        projectId: link.projectId,
        action: "share.refused",
        targetType: "file",
        targetId: row.version.fileId,
        details: { shareId: link.id, name: row.name, securityClass: tree.byId.has(row.folderId) ? tree.fileClassCode(row) : null },
      });
      throw unavailable();
    }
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
