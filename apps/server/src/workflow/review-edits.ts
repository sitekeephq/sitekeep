/**
 * Changes to a running review from the review page (issue #207): back to the previous step, and files
 * added or removed. Each is permission-checked, recorded on the instance (workflow_actions), audited and
 * notified like the other transitions. Imported reviews (`reviews.external`) never get here (routes).
 */
import { can } from "@sitekeep/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "../core/platform/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import { FolderTree, type ProjectAccess } from "../core/security/access.js";
import { DEFAULT_LANGUAGE, msg } from "../i18n/index.js";
import { fileVersions, files, reviewFiles, reviewMarks, workflowActions, workflowInstances } from "../db/schema.js";
import { enterStep } from "./chain.js";
import { isAssignee } from "./engine.js";
import { currentStepDelegates, enterStepDelegates, isStepDelegate } from "./delegation.js";
import { afterEvaluate, evaluateReview, notifyStepAssignees } from "./review-engine.js";
import { planReviewTransition } from "../cde/review-transition.js";
import { SUBJECT_REVIEW, reviewLabel, reviewLink, type InstanceRow, type ReviewCtx, type ReviewRow } from "./review-types.js";
import { actorFor, memberWithRoles, notify, projectMemberRows, resolveAssigneeUsers } from "./service.js";
import type { Db } from "../db/index.js";

/** Project admins and the starter manage a review's files. */
export function canEditReviewFiles(a: ProjectAccess, review: ReviewRow, instance: InstanceRow): boolean {
  return !review.external && instance.status === "running" && (a.isProjectAdmin || review.createdBy === a.user.id);
}

/**
 * Who may send a review back one step: project admins, the starter, and the people (or their delegates)
 * of the current step — the step that received the work sends it back.
 */
export async function canReturnReview(db: Db, a: ProjectAccess, review: ReviewRow, instance: InstanceRow): Promise<boolean> {
  if (review.external || instance.status !== "running" || instance.stepIndex === 0) return false;
  if (a.isProjectAdmin || review.createdBy === a.user.id) return true;
  if (isStepDelegate(instance, a.user.id)) return true;
  const member = await memberWithRoles(db, a.project.id, a.user.id);
  return isAssignee(instance.template.steps[instance.stepIndex]!, actorFor(a.user, member, instance.startedBy));
}

async function loadInstanceRow(db: Db, reviewId: string): Promise<InstanceRow> {
  const [instance] = await db
    .select()
    .from(workflowInstances)
    .where(and(eq(workflowInstances.subjectType, SUBJECT_REVIEW), eq(workflowInstances.subjectId, reviewId)));
  if (!instance) throw notFound(msg("workflow:entities.review"));
  return instance;
}

async function lockInstance(tx: Db, reviewId: string): Promise<InstanceRow> {
  const [instance] = await tx
    .select()
    .from(workflowInstances)
    .where(and(eq(workflowInstances.subjectType, SUBJECT_REVIEW), eq(workflowInstances.subjectId, reviewId)))
    .for("update");
  if (!instance) throw notFound(msg("workflow:entities.review"));
  if (instance.status !== "running") throw conflict(msg("workflow:errors.reviewNotOpen"));
  return instance;
}

/** People of the step the instance is on (assignees and delegates), less the actor. */
async function stepPeople(db: Db, review: ReviewRow, instance: InstanceRow, actorId: string): Promise<string[]> {
  const members = await projectMemberRows(db, review.projectId);
  const step = instance.template.steps[instance.stepIndex]!;
  return [
    ...resolveAssigneeUsers(step.assignees, members, instance.startedBy),
    ...currentStepDelegates(instance).map((d) => d.userId),
  ].filter((u) => u !== actorId);
}

/**
 * Back to the previous step. The answers given in the previous step and so far in the current one are
 * withdrawn (kept in the action's details and the audit record), the files lose the previous step's
 * result, the previous step's people are asked again and its due date restarts. Files already sent back
 * to the originator by a stop stage stay where they are.
 */
export async function returnToPreviousStep(ctx: ReviewCtx, a: ProjectAccess, review: ReviewRow, input: { comment?: string | null; stepIndex?: number }) {
  const { db } = ctx;
  const comment = input.comment?.trim() || null;
  const { instance, from, to } = await db.transaction(async (tx) => {
    const before = await lockInstance(tx, review.id);
    if (input.stepIndex !== undefined && input.stepIndex !== before.stepIndex) throw conflict(msg("workflow:errors.stepMovedOn"));
    if (before.stepIndex === 0) throw conflict(msg("workflow:errors.returnFirstStep"));
    if (!(await canReturnReview(tx, a, review, before))) throw forbidden(msg("workflow:errors.returnNotAllowed"));
    const from = before.stepIndex;
    const to = from - 1;
    const rfs = await tx.select().from(reviewFiles).where(eq(reviewFiles.reviewId, review.id));
    const withdrawn = rfs.length
      ? await tx
          .select()
          .from(reviewMarks)
          .where(and(inArray(reviewMarks.reviewFileId, rfs.map((rf) => rf.id)), inArray(reviewMarks.stepIndex, [to, from])))
      : [];
    if (withdrawn.length) await tx.delete(reviewMarks).where(inArray(reviewMarks.id, withdrawn.map((m) => m.id)));
    for (const rf of rfs) {
      if (rf.stoppedAtStep !== null && rf.stoppedAtStep !== undefined) continue;
      const stepResults = { ...rf.stepResults };
      const stepCodes = { ...(rf.stepCodes ?? {}) };
      delete stepResults[String(to)];
      delete stepCodes[String(to)];
      await tx.update(reviewFiles).set({ stepResults, stepCodes }).where(eq(reviewFiles.id, rf.id));
    }
    const now = new Date();
    const due = enterStep(before.template, from, to, now, before.stageDueAt ?? null);
    const [instance] = await tx
      .update(workflowInstances)
      .set({ stepIndex: to, stepStartedAt: now, stepDueAt: due.stepDueAt, stageDueAt: due.stageDueAt, updatedAt: now })
      .where(eq(workflowInstances.id, before.id))
      .returning();
    await enterStepDelegates(tx, instance!);
    await tx.insert(workflowActions).values({
      instanceId: before.id,
      stepIndex: to,
      kind: "return_step",
      userId: a.user.id,
      comment,
      details: {
        from,
        to,
        withdrawn: withdrawn.map((m) => ({
          reviewFileId: m.reviewFileId,
          stepIndex: m.stepIndex,
          userId: m.userId,
          onBehalfOfUserId: m.onBehalfOfUserId,
          outcome: m.outcome,
          code: m.optionCode ?? m.outcome,
          comment: m.comment,
          at: m.at.toISOString(),
        })),
      },
      at: now,
    });
    return { instance: instance!, from, to };
  });
  const steps = instance.template.steps;
  await audit(db, {
    projectId: review.projectId,
    userId: a.user.id,
    action: "review.returned_step",
    targetType: "review",
    targetId: review.id,
    details: { number: review.number, name: review.name, from, to, fromStep: steps[from]!.name, toStep: steps[to]!.name, comment },
  });
  // The starter learns, the step that answered before is asked again.
  await notify(db, [review.createdBy].filter((u) => u !== a.user.id), {
    projectId: review.projectId,
    kind: "review.returned_step",
    title: msg("workflow:notifications.stepReturned", { review: reviewLabel(review), step: steps[to]!.name }),
    body: comment,
    link: reviewLink(review.projectId, review.id),
    actorId: a.user.id,
  });
  await notifyStepAssignees(db, review, instance, a.user.id);
  return instance;
}

/** Adds pinned versions to a running review (files not in it yet; view permission like a start). */
export async function addReviewFiles(ctx: ReviewCtx, a: ProjectAccess, review: ReviewRow, versionIds: string[]) {
  const { db } = ctx;
  const current = await loadInstanceRow(db, review.id);
  if (current.status !== "running") throw conflict(msg("workflow:errors.reviewNotOpen"));
  if (!canEditReviewFiles(a, review, current)) throw forbidden(msg("workflow:errors.editFilesNotAllowed"));
  const ids = [...new Set(versionIds)];
  const rows = await db
    .select()
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(and(inArray(fileVersions.id, ids), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
  if (rows.length !== ids.length) throw notFound(msg("workflow:entities.version"));
  if (new Set(rows.map((r) => r.files.id)).size !== rows.length) throw badRequest(msg("workflow:errors.twoVersionsSameFile"));
  const tree = await FolderTree.load(db, a.project.id);
  for (const r of rows) {
    if (!tree.byId.has(r.files.folderId) || !tree.visible(a.principal, r.files.folderId)) throw notFound(msg("workflow:entities.version"));
    // Security class (#279): a file the caller may not see is not added either.
    if (tree.fileRestricted(a.principal, r.files, "hideFromOthers")) throw notFound(msg("workflow:entities.version"));
    if (!can(tree.permission(a.principal, r.files.folderId).level, "view"))
      throw forbidden(msg("workflow:errors.noViewPermission", { name: r.files.name }));
  }
  const { instance, added } = await db.transaction(async (tx) => {
    const instance = await lockInstance(tx, review.id);
    if (!canEditReviewFiles(a, review, instance)) throw forbidden(msg("workflow:errors.editFilesNotAllowed"));
    const present = await tx.select().from(reviewFiles).where(eq(reviewFiles.reviewId, review.id));
    const dup = rows.find((r) => present.some((p) => p.fileId === r.files.id));
    if (dup) throw conflict(msg("workflow:errors.fileAlreadyInReview", { name: dup.files.name }));
    // ISO 19650 (enforced projects): the added files must be allowed into the review's target state too.
    const start = await tx
      .select({ details: workflowActions.details })
      .from(workflowActions)
      .where(and(eq(workflowActions.instanceId, instance.id), eq(workflowActions.kind, "start")));
    const plan = await planReviewTransition(tx, {
      projectId: a.project.id,
      tree,
      templateId: instance.templateId ?? instance.template.templateId ?? "",
      rows,
      targetFolderId: review.targetFolderId,
      targetSuitability: (start[0]?.details?.targetSuitability as string | undefined) ?? null,
      lang: ctx.lang ?? DEFAULT_LANGUAGE,
    });
    if (plan.problems.length) throw badRequest(plan.problems.join(" "), plan.problems);
    const added = await tx
      .insert(reviewFiles)
      .values(rows.map((r) => ({ reviewId: review.id, fileId: r.files.id, fileVersionId: r.file_versions.id, sourceFolderId: r.files.folderId })))
      .returning();
    const list = rows.map((r) => ({ reviewFileId: added.find((x) => x.fileId === r.files.id)!.id, name: r.files.name, version: r.file_versions.version }));
    await tx.insert(workflowActions).values({
      instanceId: instance.id,
      stepIndex: instance.stepIndex,
      kind: "files_added",
      userId: a.user.id,
      details: { files: list },
    });
    return { instance, added: list };
  });
  await audit(db, {
    projectId: review.projectId,
    userId: a.user.id,
    action: "review.files_added",
    targetType: "review",
    targetId: review.id,
    details: { number: review.number, name: review.name, stepIndex: instance.stepIndex, files: added },
  });
  await notify(db, await stepPeople(db, review, instance, a.user.id), {
    projectId: review.projectId,
    kind: "review.files_changed",
    title: msg("workflow:notifications.filesAdded", { review: reviewLabel(review), count: added.length }),
    body: added.map((f) => f.name).join(", "),
    link: reviewLink(review.projectId, review.id),
    actorId: a.user.id,
  });
  return added;
}

/**
 * Takes a file out of a running review. Its answers go with it (kept in the action's details); at least
 * one file still in the chain must remain. When the remaining files complete the step, it moves on.
 */
export async function removeReviewFile(ctx: ReviewCtx, a: ProjectAccess, review: ReviewRow, reviewFileId: string, comment: string | null) {
  const { db } = ctx;
  const result = await db.transaction(async (tx) => {
    const instance = await lockInstance(tx, review.id);
    if (!canEditReviewFiles(a, review, instance)) throw forbidden(msg("workflow:errors.editFilesNotAllowed"));
    const rfs = await tx.select().from(reviewFiles).where(eq(reviewFiles.reviewId, review.id));
    const target = rfs.find((rf) => rf.id === reviewFileId);
    if (!target) throw notFound(msg("workflow:entities.file"));
    const rest = rfs.filter((rf) => rf.id !== reviewFileId);
    if (!rest.some((rf) => rf.stoppedAtStep === null || rf.stoppedAtStep === undefined)) throw conflict(msg("workflow:errors.lastFile"));
    const [info] = await tx
      .select({ name: files.name, version: fileVersions.version })
      .from(fileVersions)
      .innerJoin(files, eq(files.id, fileVersions.fileId))
      .where(eq(fileVersions.id, target.fileVersionId));
    const marks = await tx.select().from(reviewMarks).where(eq(reviewMarks.reviewFileId, target.id));
    await tx.delete(reviewFiles).where(eq(reviewFiles.id, target.id));
    await tx.insert(workflowActions).values({
      instanceId: instance.id,
      stepIndex: instance.stepIndex,
      kind: "files_removed",
      userId: a.user.id,
      comment,
      details: {
        files: [{ fileId: target.fileId, fileVersionId: target.fileVersionId, name: info?.name ?? "?", version: info?.version ?? null }],
        stepResults: target.stepResults,
        marks: marks.map((m) => ({ stepIndex: m.stepIndex, userId: m.userId, outcome: m.outcome, code: m.optionCode ?? m.outcome, comment: m.comment })),
      },
    });
    // Answers already given may now cover every remaining file: the step completes then.
    const ev = await evaluateReview(tx, review, instance, rest, a.user.id);
    return { ev, name: info?.name ?? "?", version: info?.version ?? null, before: instance };
  });
  await audit(db, {
    projectId: review.projectId,
    userId: a.user.id,
    action: "review.files_removed",
    targetType: "review",
    targetId: review.id,
    details: { number: review.number, name: review.name, stepIndex: result.before.stepIndex, files: [{ name: result.name, version: result.version }], comment },
  });
  await notify(db, await stepPeople(db, review, result.before, a.user.id), {
    projectId: review.projectId,
    kind: "review.files_changed",
    title: msg("workflow:notifications.fileRemoved", { review: reviewLabel(review), name: result.name }),
    body: comment,
    link: reviewLink(review.projectId, review.id),
    actorId: a.user.id,
  });
  if (result.ev.stepCompleted) await afterEvaluate(ctx, review, result.ev, a.user.id);
  return result.ev.instance;
}
