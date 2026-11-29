/**
 * Review page (issue #207): the review's own markups and stamps, the pinned files' content for the
 * side-by-side viewer, back to the previous step, and files added / removed while the review runs.
 *
 * Review markups are seen by everyone who sees the review, on the review page only. They reach the
 * file's general markups only when released (explicit, audited). Imported reviews (`reviews.external`)
 * take none of these actions.
 */
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { splitExtension } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { isUuid, projectAccess, userNames } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import type { Db } from "../../db/index.js";
import { fileMarkups, fileVersions, files, issueLinks, reviewFiles } from "../../db/schema.js";
import { conflict, forbidden, notFound } from "../../core/platform/http.js";
import { msg, requestLanguage } from "../../i18n/index.js";
import { loadVersion } from "../../modules/documents/public.js";
import { INLINE_TYPES, pageSchema, requireMarkup, shapesSchema, toMarkupDto } from "../../coordination/routes/markups.js";
import { loadVisibleReview } from "../review-access.js";
import { loadInstance, type ReviewRow } from "../reviews.js";
import { addReviewFiles, removeReviewFile, returnToPreviousStep } from "../review-edits.js";
import { requireLinkedView } from "../../modules/documents/files.js";
import { logClassAccess } from "../../core/security/security-classes.js";
import { reviewDetail } from "./reviews.js";

/** Imported reviews are read-only: 409 for any action. */
function requireNative(review: ReviewRow): ReviewRow {
  if (review.external) throw conflict(msg("workflow:errors.reviewExternal"));
  return review;
}

async function requireRunning(db: Db, review: ReviewRow) {
  if ((await loadInstance(db, review.id)).status !== "running") throw conflict(msg("workflow:errors.reviewMarkupClosed"));
}

/** The review file pinned to this version (markups and content are for the review's own versions). */
async function pinnedFile(db: Db, reviewId: string, versionId: string) {
  if (!isUuid(versionId)) throw notFound(msg("workflow:errors.versionNotInReview"));
  const [row] = await db
    .select()
    .from(reviewFiles)
    .where(and(eq(reviewFiles.reviewId, reviewId), eq(reviewFiles.fileVersionId, versionId)));
  if (!row) throw notFound(msg("workflow:errors.versionNotInReview"));
  return row;
}

async function loadReviewMarkup(db: Db, reviewId: string, mid: string) {
  if (!isUuid(mid)) throw notFound(msg("coordination:entities.markup"));
  const [markup] = await db
    .select()
    .from(fileMarkups)
    .where(and(eq(fileMarkups.id, mid), eq(fileMarkups.reviewId, reviewId)));
  if (!markup) throw notFound(msg("coordination:entities.markup"));
  return markup;
}

export async function reviewPageRoutes(api: FastifyInstance, deps: AppDeps) {
  const { db, storage } = deps;
  const base = { db, jobs: deps.jobs };
  const ctxFor = (req: Parameters<typeof requestLanguage>[0]) => ({ ...base, lang: requestLanguage(req) });

  /** Pinned content inline (PDF, images) for the side-by-side viewer; reviewers need no folder rights. */
  api.get<{ Params: { pid: string; rid: string; rfid: string } }>("/projects/:pid/reviews/:rid/files/:rfid/content", async (req, reply) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = await loadVisibleReview(db, a, req.params.rid);
    if (!isUuid(req.params.rfid)) throw notFound(msg("workflow:entities.file"));
    const [row] = await db
      .select()
      .from(reviewFiles)
      .innerJoin(fileVersions, eq(fileVersions.id, reviewFiles.fileVersionId))
      .innerJoin(files, eq(files.id, reviewFiles.fileId))
      .where(and(eq(reviewFiles.id, req.params.rfid), eq(reviewFiles.reviewId, review.id)));
    if (!row) throw notFound(msg("workflow:entities.file"));
    // Security class (#279): hidden from members outside its roles, no content to outside connections.
    const tree = await requireLinkedView(db, a, row.files, msg("workflow:entities.file"));
    await logClassAccess(db, tree, a, row.files, "content", { versionId: row.file_versions.id, reviewId: review.id });
    const classed = tree.fileClass(row.files);
    const name = row.files.name;
    const type = INLINE_TYPES[splitExtension(name).extension.toLowerCase()];
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    reply.header("Content-Disposition", `${type ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header("Content-Type", type ?? "application/octet-stream");
    reply.header("Content-Length", String(row.file_versions.size));
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    reply.header("Cache-Control", classed.logAccess || classed.watermark ? "private, no-store" : "private, max-age=3600");
    return reply.send(storage.get(row.file_versions.storageKey));
  });

  /** The review's markups (all of them, or one pinned version's). */
  api.get<{ Params: { pid: string; rid: string }; Querystring: { versionId?: string } }>("/projects/:pid/reviews/:rid/markups", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = await loadVisibleReview(db, a, req.params.rid);
    if (req.query.versionId) await pinnedFile(db, review.id, req.query.versionId);
    const rows = await db
      .select()
      .from(fileMarkups)
      .where(and(eq(fileMarkups.reviewId, review.id), req.query.versionId ? eq(fileMarkups.versionId, req.query.versionId) : undefined))
      .orderBy(asc(fileMarkups.createdAt));
    const names = await userNames(db, rows.map((r) => r.authorId));
    return rows.map((r) => toMarkupDto(r, names));
  });

  api.post<{ Params: { pid: string; rid: string } }>("/projects/:pid/reviews/:rid/markups", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    await requireRunning(db, review);
    const body = z.object({ versionId: z.string().uuid(), page: pageSchema, shapes: shapesSchema }).parse(req.body);
    const rf = await pinnedFile(db, review.id, body.versionId);
    const [row] = await db
      .insert(fileMarkups)
      .values({ versionId: body.versionId, page: body.page, shapes: body.shapes, authorId: a.user.id, reviewId: review.id })
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "markup.created",
      targetType: "file",
      targetId: rf.fileId,
      details: { markupId: row!.id, reviewId: review.id, reviewNumber: review.number, page: body.page, stamps: body.shapes.filter((s) => s.type === "stamp").length },
    });
    return toMarkupDto(row!, new Map([[a.user.id, a.user.name]]));
  });

  api.patch<{ Params: { pid: string; rid: string; mid: string } }>("/projects/:pid/reviews/:rid/markups/:mid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    const markup = await loadReviewMarkup(db, review.id, req.params.mid);
    if (markup.authorId !== a.user.id) throw forbidden(msg("coordination:errors.markupOwnOnly"));
    if (markup.releasedAt) throw conflict(msg("coordination:errors.markupReleased"));
    await requireRunning(db, review);
    const body = z.object({ page: pageSchema.optional(), shapes: shapesSchema.optional() }).parse(req.body);
    const [row] = await db.update(fileMarkups).set({ ...body, updatedAt: new Date() }).where(eq(fileMarkups.id, markup.id)).returning();
    const rf = await pinnedFile(db, review.id, markup.versionId);
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "markup.updated",
      targetType: "file",
      targetId: rf.fileId,
      details: { markupId: markup.id, reviewId: review.id },
    });
    return toMarkupDto(row!, new Map([[a.user.id, a.user.name]]));
  });

  api.delete<{ Params: { pid: string; rid: string; mid: string } }>("/projects/:pid/reviews/:rid/markups/:mid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    const markup = await loadReviewMarkup(db, review.id, req.params.mid);
    if (markup.authorId !== a.user.id) throw forbidden(msg("coordination:errors.markupOwnOnly"));
    if (markup.releasedAt) throw conflict(msg("coordination:errors.markupReleased"));
    await requireRunning(db, review);
    await db.transaction(async (tx) => {
      await tx.delete(issueLinks).where(and(eq(issueLinks.kind, "markup"), eq(issueLinks.targetId, markup.id)));
      await tx.delete(fileMarkups).where(eq(fileMarkups.id, markup.id));
    });
    const [rf] = await db.select({ fileId: fileVersions.fileId }).from(fileVersions).where(eq(fileVersions.id, markup.versionId));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "markup.deleted",
      targetType: "file",
      targetId: rf?.fileId,
      details: { markupId: markup.id, reviewId: review.id },
    });
    return { ok: true };
  });

  /**
   * Releases a review markup to the file's general markups: by its author, the review's starter or a
   * project admin who may mark up the file. Allowed after the review ends too (that is when it is usual).
   */
  api.post<{ Params: { pid: string; rid: string; mid: string } }>("/projects/:pid/reviews/:rid/markups/:mid/release", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    const markup = await loadReviewMarkup(db, review.id, req.params.mid);
    if (!(markup.authorId === a.user.id || review.createdBy === a.user.id || a.isProjectAdmin))
      throw forbidden(msg("coordination:errors.releaseNotAllowed"));
    const v = await loadVersion(db, a.project.id, markup.versionId, req.user!);
    requireMarkup(v.tree, v.a, v.file);
    if (markup.releasedAt) return toMarkupDto(markup, await userNames(db, [markup.authorId]));
    const now = new Date();
    const [row] = await db
      .update(fileMarkups)
      .set({ published: true, releasedAt: now, releasedBy: a.user.id, updatedAt: now })
      .where(eq(fileMarkups.id, markup.id))
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "markup.released",
      targetType: "file",
      targetId: v.file.id,
      details: { markupId: markup.id, reviewId: review.id, reviewNumber: review.number, version: v.version.version, page: markup.page },
    });
    return toMarkupDto(row!, await userNames(db, [row!.authorId]));
  });

  // ---- Running review: previous step, files -------------------------------------------------

  api.post<{ Params: { pid: string; rid: string } }>("/projects/:pid/reviews/:rid/return", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    const body = z
      .object({ comment: z.string().trim().max(5000).nullable().optional(), stepIndex: z.number().int().min(0).optional() })
      .parse(req.body ?? {});
    await returnToPreviousStep(ctxFor(req), a, review, body);
    return reviewDetail(db, a, review, requestLanguage(req));
  });

  api.post<{ Params: { pid: string; rid: string } }>("/projects/:pid/reviews/:rid/files", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
    const body = z.object({ versionIds: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    await addReviewFiles(ctxFor(req), a, review, body.versionIds);
    return reviewDetail(db, a, review, requestLanguage(req));
  });

  api.delete<{ Params: { pid: string; rid: string; rfid: string }; Querystring: { comment?: string } }>(
    "/projects/:pid/reviews/:rid/files/:rfid",
    async (req) => {
      const a = await projectAccess(db, req.params.pid, req.user!);
      const review = requireNative(await loadVisibleReview(db, a, req.params.rid));
      if (!isUuid(req.params.rfid)) throw notFound(msg("workflow:entities.file"));
      const comment = z.string().trim().max(5000).optional().parse(req.query.comment) || null;
      await removeReviewFile(ctxFor(req), a, review, req.params.rfid, comment);
      return reviewDetail(db, a, review, requestLanguage(req));
    },
  );
}
