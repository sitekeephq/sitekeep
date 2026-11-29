/**
 * External document links and external transmittals (docs/features/DOCUMENT_SHARING.md).
 *
 * Security rules, all enforced here on the server:
 *  - the token is 256 random bits (newToken), shown once; only its SHA-256 is stored;
 *  - a link has an expiry (at most `maxDays`, 90 by default) that every request checks, and can be revoked;
 *  - an optional password is stored hashed (scrypt, like account passwords);
 *  - a link opens only the file versions listed for it, never a folder, a listing or anything searchable;
 *  - wrong tokens and wrong passwords are rate limited (per client address and per link);
 *  - an administrator can switch external links off for the whole installation.
 */
import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../../app/deps.js";
import { putSetting } from "../../ai/settings.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest, forbidden, notFound } from "../../core/platform/http.js";
import { hashPassword, hashToken, newToken } from "../../core/security/auth.js";
import { FolderTree, projectAccess, requireProjectAdmin, userNames } from "../../core/security/access.js";
import { requireClassAllows } from "../../core/security/security-classes.js";
import type { Db } from "../../db/index.js";
import { fileVersions, files, shareLinkItems, shareLinks, workLinks, workTypes, works } from "../../db/schema.js";
import { loadVisibleWork } from "../../works/work-core.js";
import { msg, requestLanguage, tFor } from "../../i18n/index.js";
import { publicBaseUrl } from "../../oauth/config.js";
import { outboundCall } from "../../privacy/outbound.js";
import { refreshPrivacyState } from "../../privacy/settings.js";
import { outboundRefusalMsg } from "../../privacy/outbound.js";
import { requireDownload } from "./files.js";
import { SHARING_SETTINGS_KEY, externalLinksActive, getSharingSettings, type SharingSettings } from "./share-settings.js";

const DEFAULT_DAYS = 7;
export const MAX_ITEMS = 100;
export const MAX_RECIPIENTS = 50;

export type ShareStatus = "active" | "expired" | "revoked";

export function shareStatus(link: { expiresAt: Date; revokedAt: Date | null }, now = new Date()): ShareStatus {
  if (link.revokedAt) return "revoked";
  return link.expiresAt.getTime() <= now.getTime() ? "expired" : "active";
}

export const shareUrl = (base: string, token: string) => `${base.replace(/\/+$/, "")}/share#${token}`;

const createBody = z.object({
  versionIds: z.array(z.string().uuid()).min(1).max(MAX_ITEMS),
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().max(2000).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
  password: z.string().min(8).max(200).optional(),
  /** Present = an external transmittal: one link (and one status) per recipient. */
  recipients: z
    .array(z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().max(320).pipe(z.email()).optional() }))
    .min(1)
    .max(MAX_RECIPIENTS)
    .optional(),
  sendMail: z.boolean().optional(),
  /** External transmittal: the Works transmittal record it belongs to (#207). */
  workId: z.string().uuid().optional(),
});

export async function shareRoutes(api: FastifyInstance, deps: AppDeps & { oauth: Parameters<typeof publicBaseUrl>[0] }): Promise<void> {
  const { db } = deps;

  /** What the screens need to know before offering "external link". */
  api.get("/sharing/settings", async (): Promise<SharingSettings & { active: boolean }> => ({
    ...(await getSharingSettings(db)),
    active: await externalLinksActive(db),
  }));

  api.get("/admin/sharing", async (req) => {
    if (!req.user!.isAdmin) throw forbidden();
    return getSharingSettings(db);
  });

  api.put("/admin/sharing", async (req) => {
    if (!req.user!.isAdmin) throw forbidden();
    const body = z
      .object({ externalLinksEnabled: z.boolean().optional(), maxDays: z.number().int().min(1).max(365).optional() })
      .parse(req.body);
    const next = { ...(await getSharingSettings(db)), ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    await putSetting(db, SHARING_SETTINGS_KEY, next, req.user!.id);
    await audit(db, { userId: req.user!.id, action: "share.settings_updated", details: { ...next } });
    return next;
  });

  /** Links of the project: the caller's own, or all of them for a project administrator. */
  api.get<{ Params: { pid: string }; Querystring: { versionId?: string; workId?: string } }>("/projects/:pid/shares", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    // The external sends of one Works transmittal: everyone who may see the record sees them.
    const forWork = req.query.workId ? (await loadVisibleWork(db, a, req.query.workId)).work : null;
    const where: SQL[] = [eq(shareLinks.projectId, a.project.id)];
    if (forWork) where.push(eq(shareLinks.workId, forWork.id));
    const rows = await db
      .select()
      .from(shareLinks)
      .where(and(...where))
      .orderBy(desc(shareLinks.createdAt))
      .limit(500);
    const visible = forWork || a.isProjectAdmin || req.user!.isAdmin ? rows : rows.filter((r) => r.createdBy === a.user.id);
    const workIds = [...new Set(visible.map((r) => r.workId).filter((x): x is string => !!x))];
    const workRows = workIds.length ? await db.select({ id: works.id, number: works.number, title: works.title }).from(works).where(inArray(works.id, workIds)) : [];
    const workOf = new Map(workRows.map((w) => [w.id, w]));
    const items = visible.length
      ? await db
          .select({ linkId: shareLinkItems.linkId, versionId: shareLinkItems.versionId, name: files.name, version: fileVersions.version })
          .from(shareLinkItems)
          .innerJoin(fileVersions, eq(fileVersions.id, shareLinkItems.versionId))
          .innerJoin(files, eq(files.id, fileVersions.fileId))
          .where(inArray(shareLinkItems.linkId, visible.map((r) => r.id)))
      : [];
    const names = await userNames(db, visible.map((r) => r.createdBy));
    const now = new Date();
    return visible
      .map((r) => ({
        id: r.id,
        groupId: r.groupId,
        work: r.workId ? (workOf.get(r.workId) ?? null) : null,
        kind: r.kind,
        title: r.title,
        recipientName: r.recipientName,
        recipientEmail: r.recipientEmail,
        status: shareStatus(r, now),
        hasPassword: !!r.passwordHash,
        expiresAt: r.expiresAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
        createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
        mailed: !!r.mailedAt,
        seenCount: r.seenCount,
        firstSeenAt: r.firstSeenAt?.toISOString() ?? null,
        lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
        downloadCount: r.downloadCount,
        lastDownloadAt: r.lastDownloadAt?.toISOString() ?? null,
        items: items.filter((i) => i.linkId === r.id).map((i) => ({ versionId: i.versionId, name: i.name, version: i.version })),
      }))
      .filter((r) => !req.query.versionId || r.items.some((i) => i.versionId === req.query.versionId));
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/shares", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const settings = await getSharingSettings(db);
    if (!(await externalLinksActive(db))) throw forbidden(msg("documents:share.disabled"));
    const body = createBody.parse(req.body);
    const days = Math.min(body.expiresInDays ?? DEFAULT_DAYS, settings.maxDays);
    const versionIds = [...new Set(body.versionIds)];
    const rows = await db
      .select({ version: fileVersions, file: files })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(and(inArray(fileVersions.id, versionIds), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
    if (rows.length !== versionIds.length) throw notFound(msg("documents:entities.fileVersion"));
    const tree = await FolderTree.load(db, a.project.id);
    // Whoever may download a file may send it on; someone who may not download it cannot hand it out either.
    for (const r of rows) {
      if (!tree.byId.has(r.file.folderId)) throw notFound(msg("documents:entities.file"));
      requireDownload(tree, a, r.file);
      // Security class (#279): a class that limits sharing allows links only to its roles.
      requireClassAllows(tree, a, r.file, "restrictShare");
    }
    // A Works transmittal record the caller can see; only for an external transmittal.
    let workId: string | null = null;
    if (body.workId) {
      if (!body.recipients) throw badRequest(msg("documents:share.workNeedsRecipients"));
      const { work, type } = await loadVisibleWork(db, a, body.workId);
      if (type.category !== "transmittal") throw badRequest(msg("documents:share.workNotTransmittal"));
      workId = work.id;
    }
    const expiresAt = new Date(Date.now() + days * 86_400_000);
    const passwordHash = body.password ? await hashPassword(body.password) : null;
    const groupId = body.recipients ? crypto.randomUUID() : null;
    const targets = body.recipients ?? [{ name: null as string | null, email: undefined as string | undefined }];
    const created: { id: string; recipientName: string | null; recipientEmail: string | null; url: string; mailed: boolean }[] = [];
    for (const target of targets) {
      const token = newToken("share");
      const link = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(shareLinks)
          .values({
            projectId: a.project.id,
            groupId,
            workId,
            kind: body.recipients ? "transmittal" : "link",
            title: body.title,
            message: body.message || null,
            recipientName: target.name,
            recipientEmail: target.email ?? null,
            tokenHash: hashToken(token),
            passwordHash,
            expiresAt,
            createdBy: a.user.id,
          })
          .returning();
        await tx.insert(shareLinkItems).values(versionIds.map((versionId) => ({ linkId: row!.id, versionId })));
        return row!;
      });
      const url = shareUrl(publicBaseUrl(deps.oauth, req), token);
      let mailed = false;
      if (body.sendMail && target.email)
        mailed = await mailShare(deps, { to: target.email, name: target.name ?? "", sender: a.user.name, project: a.project.name, title: body.title, message: body.message ?? "", url, expiresAt, hasPassword: !!passwordHash, language: requestLanguage(req) });
      if (mailed) await db.update(shareLinks).set({ mailedAt: new Date() }).where(eq(shareLinks.id, link.id));
      await audit(db, {
        projectId: a.project.id,
        userId: a.user.id,
        action: "share.created",
        targetType: "share",
        targetId: link.id,
        details: { title: body.title, kind: link.kind, files: versionIds.length, recipient: target.name, expiresAt: expiresAt.toISOString(), password: !!passwordHash, ...(workId ? { workId } : {}) },
      });
      created.push({ id: link.id, recipientName: target.name, recipientEmail: target.email ?? null, url, mailed });
    }
    return { groupId, expiresAt: expiresAt.toISOString(), links: created };
  });

  /**
   * Works transmittal records the chosen versions are attached to (newest first), so an external
   * transmittal can be filed under the record that already exists for them (#207).
   */
  api.get<{ Params: { pid: string }; Querystring: { versionIds?: string } }>("/projects/:pid/shares/transmittal-records", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const ids = String(req.query.versionIds ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f-]{36}$/i.test(s))
      .slice(0, MAX_ITEMS);
    if (!ids.length) return [];
    const rows = await db
      .selectDistinct({ id: works.id, number: works.number, title: works.title, createdAt: works.createdAt })
      .from(workLinks)
      .innerJoin(works, eq(works.id, workLinks.workId))
      .innerJoin(workTypes, eq(workTypes.id, works.typeId))
      .where(and(eq(works.projectId, a.project.id), eq(workTypes.category, "transmittal"), eq(workLinks.kind, "file_version"), inArray(workLinks.targetId, ids)))
      .orderBy(desc(works.createdAt))
      .limit(20);
    const out: { id: string; number: string; title: string }[] = [];
    for (const r of rows) {
      try {
        await loadVisibleWork(db, a, r.id);
        out.push({ id: r.id, number: r.number, title: r.title });
      } catch {
        // Not visible to the caller: not offered.
      }
    }
    return out;
  });

  api.delete<{ Params: { pid: string; id: string } }>("/projects/:pid/shares/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const [link] = await db
      .select()
      .from(shareLinks)
      .where(and(eq(shareLinks.id, req.params.id), eq(shareLinks.projectId, a.project.id)));
    if (!link) throw notFound(msg("documents:share.entity"));
    if (link.createdBy !== a.user.id) requireProjectAdmin(a);
    if (!link.revokedAt) {
      await db.update(shareLinks).set({ revokedAt: new Date(), revokedBy: a.user.id }).where(eq(shareLinks.id, link.id));
      await audit(db, { projectId: a.project.id, userId: a.user.id, action: "share.revoked", targetType: "share", targetId: link.id, details: { title: link.title, recipient: link.recipientName } });
    }
    return { ok: true };
  });

}

async function mailShare(
  deps: AppDeps,
  input: { to: string; name: string; sender: string; project: string; title: string; message: string; url: string; expiresAt: Date; hasPassword: boolean; language?: string | null },
): Promise<boolean> {
  const mailer = deps.mailer;
  if (!mailer) return false;
  await refreshPrivacyState(deps.db);
  if (outboundRefusalMsg(mailer.host ?? "localhost", "smtp", "eposta")) return false;
  const t = tFor(input.language ?? "en");
  const params = {
    name: input.name,
    sender: input.sender,
    project: input.project,
    title: input.title,
    message: input.message,
    url: input.url,
    expires: input.expiresAt.toISOString().slice(0, 10),
    password: input.hasPassword ? t("documents:share.mail.passwordNote") : "",
  };
  const text = t("documents:share.mail.body", params);
  try {
    await outboundCall(
      "eposta",
      mailer.host ?? "localhost",
      { connection: "smtp", method: "SMTP", bytesOut: Buffer.byteLength(text), details: { kind: "share" } },
      () =>
        mailer.transport.sendMail({
          from: mailer.from,
          to: input.to,
          subject: t("documents:share.mail.subject", params),
          text,
          textEncoding: "quoted-printable",
          headers: { "X-Mailer": "SiteKeep" },
        }),
    );
    return true;
  } catch {
    return false;
  }
}
