/**
 * The public side of external links (docs/features/DOCUMENT_SHARING.md): no sign-in, the token is in the request
 * body (the web page keeps it in the address fragment, so it never reaches a server log or a Referer header).
 *
 *   POST /public/shares/open     token (+ password) → what the link offers; counts as "seen"
 *   POST /public/shares/ticket   token (+ password) + item → a 60-second single-use download address
 *   GET  /public/shares/file/:t  streams the file for a ticket; counts as "downloaded" and is audited
 *   POST /public/shares/preview  token (+ password) + item → whether the item can be viewed in the browser
 *                                (PDF, office through its PDF, image) and, when ready, a 60-second single-use
 *                                view address; an office PDF not made yet is queued once (deduplicated)
 *   GET  /public/shares/view/:t  the file (or its office PDF) inline for a view ticket; counts as "seen", never
 *                                as "downloaded", and is audited as share.viewed
 *   GET  /public/shares/session/:s/model|views|scene
 *                                a model's viewer data (Fragments, Revit views) or a drawing's 2D scene for a view
 *                                session (POST /public/shares/preview on a model or a drawing): 15 minutes, one
 *                                version, a few requests, the link checked again on every request; the original
 *                                file (.rvt, .ifc, .dwg, .dxf) is never served. Seen once per session, never
 *                                downloaded; audited as share.viewed
 *   POST /public/shares/thumbnail token (+ password) + item → the item's small picture (480×360 WebP, drawn by the
 *                                server: a PDF's or office file's first page, an image scaled down, a model or a
 *                                drawing); 202 {status} while it is being made, 404 when there is none. Only for
 *                                items View may show (no watermarked class); never the file itself. Not seen, not
 *                                downloaded, not audited; at most SHARE_THUMB_REQUESTS per address in ten minutes
 *
 * Every refusal for a token that is unknown, expired or revoked, or whose creator has since been deactivated,
 * looks the same (404), so a guess learns nothing. A file that is gone from the storage answers 410 and is not
 * counted as downloaded.
 */
import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { shareThumbnailKind, shareViewKind, shareViewerKind, splitExtension, type PreviewMeta } from "@sitekeep/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ResolvedDeps } from "../../app/deps.js";
import { audit } from "../../core/platform/audit.js";
import { HttpError } from "../../core/platform/http.js";
import { hasTokenPrefix, hashToken, verifyPassword } from "../../core/security/auth.js";
import { fileVersions, files, projects, shareLinkItems, shareLinks, users, versionPreviews } from "../../db/schema.js";
import { msg } from "../../i18n/index.js";
import { FailureLimiter } from "../../oauth/rate-limit.js";
import { externalLinksActive } from "./share-settings.js";
import { shareStatus } from "./share-links.js";
import { FolderTree } from "../../core/security/access.js";
import { memberPrincipal, watermarkText } from "../../core/security/security-classes.js";
import { officePdfAvailable, queuePreview } from "../../previews/service.js";
import { watermarkPdf } from "../../previews/watermark.js";
import { SCENE_VERSION } from "../../previews/scene-worker.js";
import { modelDelivery } from "../../files/model-delivery.js";
import { FILE_THUMB_TYPE, ensureFileThumbnail, fileThumbnailOf, promoteQueuedThumbnail } from "../../previews/file-thumbnails.js";

/** Unknown tokens and wrong passwords per client address in ten minutes. */
export const SHARE_IP_FAILURES = 20;
/**
 * Wrong passwords per link from one client address in fifteen minutes. Counted per address and link (not per
 * link alone), so someone guessing cannot lock the real recipient out of the link; the per-address limit above
 * still caps how many links one address can try.
 */
export const SHARE_LINK_FAILURES = 8;
/**
 * Thumbnail requests per client address in ten minutes (POST /public/shares/thumbnail), successful or not: the
 * page asks once per file in view, and again every few seconds for a minute while one is being made.
 */
export const SHARE_THUMB_REQUESTS = 600;
const TICKET_MS = 60_000;
/** An office PDF the converter could not make ("unavailable") is asked for again from a link at most this often. */
const UNAVAILABLE_RETRY_MS = 10 * 60_000;

/**
 * A view session of a model or a drawing (#386 follow-up): the 3D and 2D viewers fetch more than one file (the
 * model and its Revit views; a drawing again for model space only), so they get a short-lived session instead of
 * a single-use ticket. It opens exactly one version's viewer data and is checked against the link on every request.
 */
export const VIEW_SESSION_MS = 15 * 60_000;
/** Requests one session answers (the viewer needs one to three, and one more each time model space only is switched; View again opens a new session). */
export const VIEW_SESSION_REQUESTS = 20;

/** Image types the share page shows inline (the original file). */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
};
/** Inline content may not run anything (an SVG with script, a PDF opened directly). */
const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";

export { shareViewKind };

/** What POST /public/shares/preview answers. */
export interface SharePreviewDto {
  /** ready: `url` opens it; pending: the PDF (or the model, the drawing) is being made, ask again later; none: download it instead. */
  status: "ready" | "pending" | "none";
  kind: "pdf" | "image" | "model" | "drawing" | null;
  /** PDF, image: a single-use address. Model: its Fragments; drawing: its 2D scene (view session addresses). */
  url?: string;
  /** Model: the Revit views list (when the conversion wrote one). */
  viewsUrl?: string;
  /** Drawing: the scene of model space only (when the drawing has paper-space entities). */
  modelSpaceUrl?: string;
  /** Drawing: layers whose wipeouts are drawn below the rest (the viewer's draw order). */
  wipeoutBelow?: string[];
  /** Model, drawing: when the view session ends. */
  expiresAt?: string;
  /** none, why: the class asks for a watermark, which a 3D or 2D view cannot carry. */
  reason?: "watermark";
}

/** A view session (VIEW_SESSION_MS): one link, one version, one viewer. */
interface ViewSession {
  linkId: string;
  versionId: string;
  kind: "model" | "drawing";
  expires: number;
  /** The link's password hash when the session began: a changed password ends it. */
  passwordHash: string | null;
  uses: number;
  /** share.viewed is written once per session (on its first content request). */
  audited: boolean;
}

const body = z.object({ token: z.string().min(10).max(200), password: z.string().max(200).optional() });

type Link = typeof shareLinks.$inferSelect;

const unavailable = () => new HttpError(404, "share_unavailable", msg("documents:share.unavailable"));
const fileGone = () => new HttpError(410, "share_file_missing", msg("documents:share.fileMissing"));
const tooMany = (seconds: number) => new HttpError(429, "rate_limited", msg("documents:share.tooMany", { seconds }));

export async function sharePublicRoutes(api: FastifyInstance, deps: ResolvedDeps): Promise<void> {
  const { db, storage } = deps;
  const ipLimiter = new FailureLimiter(SHARE_IP_FAILURES, 10 * 60_000);
  const linkLimiter = new FailureLimiter(SHARE_LINK_FAILURES, 15 * 60_000);
  const thumbLimiter = new FailureLimiter(SHARE_THUMB_REQUESTS, 10 * 60_000);
  const tickets = new Map<string, { linkId: string; versionId: string; expires: number; mode: "download" | "view" }>();
  const sessions = new Map<string, ViewSession>();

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
    const rows = await db
      .select({ id: fileVersions.id, name: files.name, version: fileVersions.version, size: fileVersions.size })
      .from(shareLinkItems)
      .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(eq(shareLinkItems.linkId, link.id));
    // What View may open, by name (the server knows the model formats of the modules that are on); whether it
    // can be shown now is decided by POST /public/shares/preview.
    const items = rows.map((r) => ({ ...r, view: shareViewerKind(r.name) }));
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
    return { url: `/api/v1/public/shares/file/${issueTicket(link.id, item.versionId, "download")}` };
  });

  function issueTicket(linkId: string, versionId: string, mode: "download" | "view"): string {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.expires <= now) tickets.delete(k);
    const ticket = randomBytes(32).toString("base64url");
    tickets.set(ticket, { linkId, versionId, expires: now + TICKET_MS, mode });
    return ticket;
  }

  /** One file version of a link (the link's own items only, a deleted file never), or null. */
  async function linkItem(linkId: string, versionId: string) {
    const [row] = await db
      .select({ version: fileVersions, name: files.name, folderId: files.folderId, securityClass: files.securityClass })
      .from(shareLinkItems)
      .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
      .innerJoin(files, and(eq(files.id, fileVersions.fileId), isNull(files.deletedAt)))
      .where(and(eq(shareLinkItems.linkId, linkId), eq(shareLinkItems.versionId, versionId)));
    return row ?? null;
  }
  type Item = NonNullable<Awaited<ReturnType<typeof linkItem>>>;

  /**
   * Security class (#279): the file may have been raised since the link was made. A class that limits
   * sharing serves the link only while its maker is still allowed. Refusals are audited.
   */
  async function classAllows(link: Link, row: Item, opts: { quiet?: boolean } = {}): Promise<{ ok: boolean; tree: FolderTree }> {
    const tree = await FolderTree.load(db, link.projectId);
    const maker = link.createdBy ? await memberPrincipal(db, link.projectId, link.createdBy) : null;
    if (!tree.byId.has(row.folderId) || (tree.fileClass(row).restrictShare && (!maker || tree.fileRestricted(maker, row, "restrictShare")))) {
      // A thumbnail is part of the list, not an attempt to open the file: refused without an audit row.
      if (opts.quiet) return { ok: false, tree };
      await audit(db, {
        projectId: link.projectId,
        action: "share.refused",
        targetType: "file",
        targetId: row.version.fileId,
        details: { shareId: link.id, name: row.name, securityClass: tree.byId.has(row.folderId) ? tree.fileClassCode(row) : null },
      });
      return { ok: false, tree };
    }
    return { ok: true, tree };
  }

  /** The stored object a view shows: the PDF or image itself, or the office file's ready PDF. */
  async function viewSource(row: Item): Promise<{ key: string; type: string; name: string } | { pending: boolean } | null> {
    const kind = shareViewKind(row.name);
    const { base, extension } = splitExtension(row.name);
    if (kind === "pdf") return { key: row.version.storageKey, type: "application/pdf", name: row.name };
    if (kind === "image") return { key: row.version.storageKey, type: IMAGE_TYPES[extension.toLowerCase()] ?? "application/octet-stream", name: row.name };
    if (kind !== "office") return null;
    const [pdf] = await db
      .select()
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, row.version.id), eq(versionPreviews.kind, "pdf")));
    if (pdf?.status === "ready" && pdf.storageKey) return { key: pdf.storageKey, type: "application/pdf", name: `${base}.pdf` };
    return { pending: pdf?.status === "pending" || pdf?.status === "processing" };
  }

  /** A ticket redeemed: single use, of the right kind, and the link still valid now. */
  async function redeem(req: FastifyRequest, mode: "download" | "view"): Promise<{ link: Link; entry: { versionId: string } }> {
    const { ticket: ticketId } = req.params as { ticket: string };
    const wait = ipLimiter.retryAfter(req.ip);
    if (wait) throw tooMany(wait);
    const entry = tickets.get(ticketId);
    tickets.delete(ticketId); // single use
    if (!entry || entry.expires <= Date.now() || entry.mode !== mode) {
      ipLimiter.fail(req.ip);
      throw unavailable();
    }
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.id, entry.linkId));
    // The link may have been revoked, expired or switched off since the ticket was issued.
    if (!link || shareStatus(link) !== "active" || !(await creatorActive(link)) || !(await externalLinksActive(db))) throw unavailable();
    return { link, entry };
  }

  api.post("/public/shares/preview", { config: { public: true } }, async (req, reply): Promise<SharePreviewDto> => {
    noStore(reply);
    const input = body.extend({ itemId: z.string().uuid() }).parse(req.body);
    const { link, passwordRequired } = await resolve(req, input);
    if (passwordRequired) throw new HttpError(401, "share_password", msg("documents:share.wrongPassword"));
    const row = await linkItem(link.id, input.itemId);
    if (!row) throw unavailable();
    const viewer = shareViewerKind(row.name);
    if (viewer === "model" || viewer === "drawing") return interactivePreview(link, row, viewer);
    const kind = shareViewKind(row.name);
    const shown = kind === "image" ? "image" : kind ? "pdf" : null;
    if (!kind) return { status: "none", kind: null };
    const { ok, tree } = await classAllows(link, row);
    if (!ok) throw unavailable();
    // An image cannot carry the watermark of its class: downloaded only.
    if (kind === "image" && tree.fileClass(row).watermark) return { status: "none", kind: shown };
    const source = await viewSource(row);
    if (source && "key" in source) {
      if (!(await storage.exists(source.key))) return { status: "none", kind: shown };
      return { status: "ready", kind: shown, url: `/api/v1/public/shares/view/${issueTicket(link.id, row.version.id, "view")}` };
    }
    if (source?.pending) return { status: "pending", kind: shown };
    return { status: (await requestOfficePdf(row.version.id)) ? "pending" : "none", kind: shown };
  });

  /**
   * An office file without its PDF: made once, when a converter is configured. queuePreview leaves a PDF
   * already on its way alone, and a failed one is not tried again from here, so a recipient (or anyone
   * holding the link) asking over and over makes at most one conversion per shared version. "unavailable"
   * (the converter could not be reached) is tried again at most every ten minutes. Returns whether one was queued.
   */
  async function requestOfficePdf(versionId: string): Promise<boolean> {
    const [pdf] = await db
      .select({ status: versionPreviews.status, updatedAt: versionPreviews.updatedAt })
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "pdf")));
    const retry = !pdf || (pdf.status === "unavailable" && Date.now() - pdf.updatedAt.getTime() > UNAVAILABLE_RETRY_MS);
    if (!retry || !(await officePdfAvailable(deps.office))) return false;
    await queuePreview(db, deps.jobs, versionId, "pdf");
    return true;
  }

  /**
   * The small picture of an item on the page (file-thumbnails.ts): only what View may show (the module formats
   * the server knows; not a class that limits sharing for the link's maker, nor one that asks for a watermark,
   * which a picture cannot carry); never the file itself. Not counted as seen or downloaded, and not audited.
   */
  api.post("/public/shares/thumbnail", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const wait = thumbLimiter.retryAfter(req.ip);
    if (wait) throw tooMany(wait);
    thumbLimiter.fail(req.ip);
    const input = body.extend({ itemId: z.string().uuid() }).parse(req.body);
    const { link, passwordRequired } = await resolve(req, input);
    if (passwordRequired) throw new HttpError(401, "share_password", msg("documents:share.wrongPassword"));
    const row = await linkItem(link.id, input.itemId);
    if (!row) throw unavailable();
    const kind = shareThumbnailKind(row.name);
    if (!kind || !shareViewerKind(row.name)) throw unavailable();
    const { ok, tree } = await classAllows(link, row, { quiet: true });
    if (!ok || tree.fileClass(row).watermark) throw unavailable();
    const thumb = await fileThumbnailOf(db, row.version.id);
    if (thumb?.key && (await storage.exists(thumb.key))) {
      reply.header("Content-Type", FILE_THUMB_TYPE);
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Content-Security-Policy", SANDBOX);
      reply.header("Content-Length", String(await storage.size(thumb.key)));
      return reply.send(storage.get(thumb.key));
    }
    // Someone is looking at the page: a picture still waiting in the backfill tier moves up (as on a file card).
    if (thumb?.status === "pending") await promoteQueuedThumbnail(db, row.version.id);
    let status = thumb ? thumb.status : await ensureFileThumbnail(db, deps.jobs, row.version, row.name, { documents: true });
    // An office file never converted: its PDF is asked for as View would (at most once), the picture follows it.
    if (status === null && kind === "page" && shareViewKind(row.name) === "office" && (await requestOfficePdf(row.version.id))) status = "pending";
    if (status === "pending" || status === "processing") return reply.status(202).send({ status });
    throw unavailable();
  });

  // -------------------------------------------------------------------------------------------------------------
  // Models in 3D and drawings in 2D: a view session over the version's viewer data
  // -------------------------------------------------------------------------------------------------------------

  /** A model's viewer data: its Fragments when the conversion is ready (and the Revit views list beside it). */
  async function modelSource(row: Item): Promise<{ key: string; viewsKey: string | null } | { pending: boolean }> {
    const v = row.version;
    if (v.derivativeStatus !== "ready" || !v.derivativeKey) return { pending: v.derivativeStatus === "pending" || v.derivativeStatus === "processing" };
    if (!(await storage.exists(v.derivativeKey))) return { pending: false };
    const views = v.ifcSummary?.source?.viewsKey;
    return { key: v.derivativeKey, viewsKey: views && (await storage.exists(views)) ? views : null };
  }

  /**
   * A drawing's viewer data: its prebuilt 2D scene (the full drawing and, when it has paper-space entities, model
   * space only). Never the DWG, nor the DXF made from it or uploaded: without a current scene the drawing is not
   * shown. A scene or DXF on its way is "pending"; nothing is queued from here.
   */
  async function drawingSource(
    row: Item,
  ): Promise<{ key: string; modelKey: string | null; meta: PreviewMeta; wipeoutBelow: string[] } | { pending: boolean }> {
    const rows = await db
      .select()
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, row.version.id), inArray(versionPreviews.kind, ["dxf", "scene"])));
    const scene = rows.find((r) => r.kind === "scene");
    const dxf = rows.find((r) => r.kind === "dxf");
    if (scene?.status === "ready" && scene.storageKey && scene.meta.scene?.format === SCENE_VERSION && (await storage.exists(scene.storageKey))) {
      const modelKey = scene.meta.scene.model && scene.meta.sceneModelKey ? scene.meta.sceneModelKey : null;
      return { key: scene.storageKey, modelKey, meta: scene.meta, wipeoutBelow: dxf?.meta.cad?.normalize?.wipeoutBelow ?? [] };
    }
    const busy = (s?: string) => s === "pending" || s === "processing";
    return { pending: busy(scene?.status) || busy(dxf?.status) };
  }

  function openSession(link: Link, versionId: string, kind: ViewSession["kind"]): { id: string; expires: number } {
    const now = Date.now();
    for (const [k, v] of sessions) if (v.expires <= now) sessions.delete(k);
    // Bounded memory: the oldest sessions go first (a Map keeps insertion order).
    for (const k of sessions.keys()) {
      if (sessions.size < 5000) break;
      sessions.delete(k);
    }
    const id = randomBytes(32).toString("base64url");
    const expires = now + VIEW_SESSION_MS;
    sessions.set(id, { linkId: link.id, versionId, kind, expires, passwordHash: link.passwordHash, uses: 0, audited: false });
    return { id, expires };
  }

  /**
   * View on a model or a drawing. The security class decides as for a download (refused: the same 404); a class
   * that asks for a watermark is not shown, since a 3D or 2D view cannot carry one (downloaded only, stamped where
   * the download stamps).
   */
  async function interactivePreview(link: Link, row: Item, kind: "model" | "drawing"): Promise<SharePreviewDto> {
    const { ok, tree } = await classAllows(link, row);
    if (!ok) throw unavailable();
    if (tree.fileClass(row).watermark) return { status: "none", kind, reason: "watermark" };
    const source = kind === "model" ? await modelSource(row) : await drawingSource(row);
    if (!("key" in source)) return { status: source.pending ? "pending" : "none", kind };
    const session = openSession(link, row.version.id, kind);
    const base = `/api/v1/public/shares/session/${session.id}`;
    const expiresAt = new Date(session.expires).toISOString();
    if ("viewsKey" in source) return { status: "ready", kind, url: `${base}/model`, ...(source.viewsKey && { viewsUrl: `${base}/views` }), expiresAt };
    return {
      status: "ready",
      kind,
      url: `${base}/scene`,
      ...(source.modelKey && { modelSpaceUrl: `${base}/scene-model` }),
      wipeoutBelow: source.wipeoutBelow,
      expiresAt,
    };
  }

  /** Seen, not downloaded; share.viewed once per session (the first content request). */
  async function sessionViewed(session: ViewSession, link: Link, row: Item) {
    if (session.audited) return;
    session.audited = true;
    const now = new Date();
    await db
      .update(shareLinks)
      .set({ lastSeenAt: now, firstSeenAt: link.firstSeenAt ?? now })
      .where(eq(shareLinks.id, link.id));
    await audit(db, {
      projectId: link.projectId,
      action: "share.viewed",
      targetType: "file",
      targetId: row.version.fileId,
      details: { shareId: link.id, title: link.title, recipient: link.recipientName, name: row.name, version: row.version.version, viewer: session.kind },
    });
  }

  const SESSION_PARTS: Record<ViewSession["kind"], readonly string[]> = { model: ["model", "views"], drawing: ["scene", "scene-model"] };

  api.get("/public/shares/session/:session/:part", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const { session: id, part } = req.params as { session: string; part: string };
    const wait = ipLimiter.retryAfter(req.ip);
    if (wait) throw tooMany(wait);
    const session = sessions.get(id);
    if (!session || session.expires <= Date.now() || !SESSION_PARTS[session.kind].includes(part)) {
      if (session && session.expires <= Date.now()) sessions.delete(id);
      ipLimiter.fail(req.ip);
      throw unavailable();
    }
    const end = () => {
      sessions.delete(id);
      return unavailable();
    };
    if (++session.uses > VIEW_SESSION_REQUESTS) throw end();
    // The link as it is now: revoked, expired, switched off, its maker deactivated or its password changed since
    // the session began all end the session.
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.id, session.linkId));
    if (!link || shareStatus(link) !== "active" || link.passwordHash !== session.passwordHash) throw end();
    if (!(await creatorActive(link)) || !(await externalLinksActive(db))) throw end();
    const row = await linkItem(link.id, session.versionId);
    if (!row) throw end();
    const { ok, tree } = await classAllows(link, row);
    if (!ok || tree.fileClass(row).watermark) throw end();
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", SANDBOX);
    const { base } = splitExtension(row.name);
    const inline = (name: string) => {
      const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
      reply.header("Content-Disposition", `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    };

    if (session.kind === "model") {
      const source = await modelSource(row);
      if (!("key" in source)) throw fileGone();
      if (part === "views") {
        if (!source.viewsKey) throw unavailable();
        reply.header("Content-Type", "application/json; charset=utf-8");
        return reply.send(storage.get(source.viewsKey));
      }
      const size = await storage.size(source.key);
      const delivery = modelDelivery(row.version.ifcSummary?.viewerFile, size, req.headers["accept-encoding"]);
      await sessionViewed(session, link, row);
      inline(`${base}.frag`);
      reply.header("Content-Type", "application/octet-stream");
      reply.header("Vary", "Accept-Encoding");
      reply.header("X-Decoded-Length", String(delivery.decodedSize));
      if (delivery.contentLength !== null) reply.header("Content-Length", String(delivery.contentLength));
      if (delivery.encoding !== "identity") reply.header("Content-Encoding", delivery.encoding);
      return reply.send(delivery.body(storage.get(source.key)));
    }

    const source = await drawingSource(row);
    if (!("key" in source)) throw fileGone();
    const key = part === "scene-model" ? source.modelKey : source.key;
    if (!key) throw unavailable();
    await sessionViewed(session, link, row);
    const bytes = key === source.key ? source.meta.scene?.bytes : source.meta.scene?.model?.bytes;
    inline(`${base}.7dscene`);
    reply.header("Content-Type", "application/octet-stream");
    if (bytes) reply.header("X-Scene-Bytes", String(bytes));
    // Stored gzip; the browser inflates it.
    reply.header("Content-Encoding", "gzip");
    reply.header("Content-Length", String(await storage.size(key)));
    return reply.send(storage.get(key));
  });

  api.get("/public/shares/view/:ticket", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const { link, entry } = await redeem(req, "view");
    const row = await linkItem(link.id, entry.versionId);
    if (!row) throw unavailable();
    const { ok, tree } = await classAllows(link, row);
    if (!ok) throw unavailable();
    const source = await viewSource(row);
    if (!source || !("key" in source) || !(await storage.exists(source.key))) throw fileGone();
    // A class that asks for a watermark (#279): the PDF carries the class, the recipient and the time; an
    // image cannot carry it and is not shown. Fail closed: nothing unstamped.
    const recipient = { user: { name: link.recipientName ?? msg("documents:share.externalRecipient"), email: link.recipientEmail ?? link.title } };
    const mark = watermarkText(tree, recipient as Parameters<typeof watermarkText>[1], row);
    let stamped: Uint8Array | null = null;
    if (mark) {
      if (source.type !== "application/pdf") throw unavailable();
      stamped = await watermarkPdf(storage.get(source.key), mark).catch((err: unknown) => {
        req.log.warn({ err, shareId: link.id }, "watermark failed");
        throw new HttpError(422, "watermark_failed", msg("documents:securityClass.watermarkFailed"));
      });
    }
    const now = new Date();
    // Seen, not downloaded: the recipient looked at it in the browser.
    await db
      .update(shareLinks)
      .set({ lastSeenAt: now, firstSeenAt: link.firstSeenAt ?? now })
      .where(eq(shareLinks.id, link.id));
    await audit(db, {
      projectId: link.projectId,
      action: "share.viewed",
      targetType: "file",
      targetId: row.version.fileId,
      details: { shareId: link.id, title: link.title, recipient: link.recipientName, name: row.name, version: row.version.version },
    });
    const ascii = source.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    reply.header("Content-Disposition", `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(source.name)}`);
    reply.header("Content-Type", source.type);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", SANDBOX);
    if (stamped) {
      reply.header("Content-Length", String(stamped.byteLength));
      return reply.send(Buffer.from(stamped));
    }
    reply.header("Content-Length", String(await storage.size(source.key)));
    return reply.send(storage.get(source.key));
  });

  api.get("/public/shares/file/:ticket", { config: { public: true } }, async (req, reply) => {
    noStore(reply);
    const { link, entry } = await redeem(req, "download");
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
    // Security class (#279), checked again at download.
    if (!(await classAllows(link, row)).ok) throw unavailable();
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
