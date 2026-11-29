/**
 * Automatic review start rules (#213, Forma "Review auto-triggers").
 *
 * A rule watches folders (optionally their subfolders) for file versions that arrive by upload
 * (new file), new version, copy or move, and starts a review with its template on them.
 *
 * - Batching: the first version that a rule picks up queues the rule's job to run
 *   AUTO_REVIEW_BATCH_SECONDS (60 s) later; everything the rule picks up until then joins it and
 *   becomes one review per initiator (a multi-file upload is one review, not one per file). Of
 *   several versions of the same file in one batch only the newest goes into the review.
 * - Idempotent: one item per rule and file version (unique), so a retried upload hook or a later
 *   move of the same version does not queue it again; items are marked "started" in the same
 *   transaction that creates the review, so a retried job does not start a second one.
 * - No loops: reviews copy or move their approved files directly (review-finalization.ts), not
 *   through the upload / copy / move paths that call queueAutoReviews, and a version that a rule
 *   already took is never taken again by that rule.
 * - Permissions: the initiator (uploader or rule owner) must be a project member allowed to start
 *   reviews (reviews module on, view on the file's folder, everything startReview checks).
 *   Otherwise nothing starts for those files: the refusal is audited and the rule owner notified.
 * - Forma Sync imports (via "autodesk") do not trigger rules: Forma ran its own reviews on them.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  AUTO_REVIEW_BATCH_SECONDS,
  can,
  renderAutoReviewTitle,
  type AutoReviewEvent,
  type AutoReviewItemStatus,
} from "@sitekeep/shared";
import { audit } from "../core/platform/audit.js";
import { HttpError } from "../core/platform/http.js";
import { FolderTree, projectAccess, type AuthUser, type ProjectAccess } from "../core/security/access.js";
import type { Db } from "../db/index.js";
import {
  autoReviewItems,
  autoReviewRuleFolders,
  autoReviewRules,
  files,
  fileVersions,
  jobs as jobsTable,
  users,
  workflowTemplates,
} from "../db/schema.js";
import { DEFAULT_LANGUAGE, msg, render } from "../i18n/index.js";
import type { JobQueue, JobRow } from "../jobs/queue.js";
import { projectModules } from "../projects/modules.js";
import { fileFieldValues } from "./chain.js";
import { StandardCache, folderPath } from "./chain-service.js";
import { startReview } from "./review-start.js";
import { notify } from "./service.js";

export const AUTO_REVIEW_JOB = "auto_review_start";

export type AutoReviewRuleRow = typeof autoReviewRules.$inferSelect;
type ItemRow = typeof autoReviewItems.$inferSelect;

/** Seconds a rule collects files before it starts (SITEKEEP_AUTO_REVIEW_BATCH_SECONDS overrides). */
export function batchSeconds(): number {
  const raw = Number(process.env.SITEKEEP_AUTO_REVIEW_BATCH_SECONDS);
  return Number.isFinite(raw) && raw >= 0 ? raw : AUTO_REVIEW_BATCH_SECONDS;
}

/** Write paths that never trigger a rule. */
const IGNORED_SOURCES = new Set(["autodesk"]);

export interface AutoReviewEventInput {
  projectId: string;
  folderId: string;
  fileId: string;
  versionId: string;
  event: AutoReviewEvent;
  actorId: string | null;
  /** The write path (afterVersionAdded `via`): Forma Sync imports are left alone. */
  via?: string | null;
  /** An editor's autosave (WOPI) is no upload. */
  autosave?: boolean;
}

/** Rules of the event's project that watch its folder for its event (enabled ones only). */
export async function matchingRules(db: Db, ev: Pick<AutoReviewEventInput, "projectId" | "folderId" | "event">, tree?: FolderTree) {
  const rules = await db
    .select()
    .from(autoReviewRules)
    .where(and(eq(autoReviewRules.projectId, ev.projectId), eq(autoReviewRules.enabled, true)));
  const forEvent = rules.filter((r) => r.events.includes(ev.event));
  if (!forEvent.length) return [];
  const links = await db
    .select()
    .from(autoReviewRuleFolders)
    .where(inArray(autoReviewRuleFolders.ruleId, forEvent.map((r) => r.id)));
  let chain: string[] | null = null;
  const ancestors = async () => {
    if (!chain) {
      const t = tree ?? (await FolderTree.load(db, ev.projectId));
      chain = t.byId.has(ev.folderId) ? t.ancestry(ev.folderId) : [ev.folderId];
    }
    return chain;
  };
  const out: AutoReviewRuleRow[] = [];
  for (const rule of forEvent) {
    const folders = new Set(links.filter((l) => l.ruleId === rule.id).map((l) => l.folderId));
    if (folders.has(ev.folderId)) out.push(rule);
    else if (rule.includeSubfolders && (await ancestors()).some((id) => folders.has(id))) out.push(rule);
  }
  return out;
}

/**
 * Called after a version arrived in a folder (upload, new version, copy, move). Records it for
 * every rule that watches the folder and queues the rule's batch job. Never throws: an upload
 * does not fail because a rule could not be read.
 */
export async function queueAutoReviews(db: Db, jobs: JobQueue, ev: AutoReviewEventInput, log?: (m: string, e?: unknown) => void): Promise<number> {
  if (ev.autosave || (ev.via && IGNORED_SOURCES.has(ev.via))) return 0;
  try {
    const rules = await matchingRules(db, ev);
    let queued = 0;
    for (const rule of rules) {
      const inserted = await db
        .insert(autoReviewItems)
        .values({
          ruleId: rule.id,
          projectId: ev.projectId,
          fileId: ev.fileId,
          fileVersionId: ev.versionId,
          event: ev.event,
          actorId: ev.actorId,
        })
        .onConflictDoNothing()
        .returning({ id: autoReviewItems.id });
      if (!inserted.length) continue;
      queued++;
      // One waiting job per rule collects the batch; a running one has already taken its items.
      const [waiting] = await db
        .select({ id: jobsTable.id })
        .from(jobsTable)
        .where(and(eq(jobsTable.kind, AUTO_REVIEW_JOB), eq(jobsTable.status, "queued"), sql`${jobsTable.payload}->>'ruleId' = ${rule.id}`))
        .limit(1);
      if (!waiting) await jobs.enqueue(AUTO_REVIEW_JOB, { ruleId: rule.id }, { runAfter: new Date(Date.now() + batchSeconds() * 1000) });
    }
    return queued;
  } catch (err) {
    (log ?? ((m, e) => console.error(m, e)))(`auto review rules for version ${ev.versionId} failed`, err);
    return 0;
  }
}

async function authUser(db: Db, userId: string): Promise<AuthUser | null> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u || u.disabled || u.pending) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    isAdmin: u.isAdmin,
    companyId: u.companyId,
    language: (u.prefs as { language?: string | null }).language ?? null,
  };
}

async function finish(db: Db, ids: string[], status: AutoReviewItemStatus, error: string | null = null) {
  if (!ids.length) return;
  await db
    .update(autoReviewItems)
    .set({ status, error, doneAt: new Date() })
    .where(and(inArray(autoReviewItems.id, ids), eq(autoReviewItems.status, "pending")));
}

/** Thrown inside the start's transaction when another run took the items first. */
class AlreadyStarted extends Error {}

export interface AutoReviewJobDeps {
  db: Db;
  jobs: JobQueue;
}

/** The rule's batch job: takes its pending items and starts one review per initiator. */
export async function runAutoReviewJob(deps: AutoReviewJobDeps, job: Pick<JobRow, "id" | "payload">): Promise<void> {
  const { db } = deps;
  const ruleId = String(job.payload.ruleId);
  const [rule] = await db.select().from(autoReviewRules).where(eq(autoReviewRules.id, ruleId));
  if (!rule) return;
  // Take the waiting items (a retried job takes the same ones again).
  await db
    .update(autoReviewItems)
    .set({ jobId: job.id })
    .where(and(eq(autoReviewItems.ruleId, rule.id), eq(autoReviewItems.status, "pending"), isNull(autoReviewItems.jobId)));
  const items = await db
    .select()
    .from(autoReviewItems)
    .where(and(eq(autoReviewItems.ruleId, rule.id), eq(autoReviewItems.jobId, job.id), eq(autoReviewItems.status, "pending")))
    .orderBy(asc(autoReviewItems.createdAt));
  if (!items.length) return;
  if (!rule.enabled) {
    await finish(db, items.map((i) => i.id), "skipped", "disabled");
    return;
  }
  // The newest version per file; older ones of the same batch are left out.
  const versions = await db
    .select({ id: fileVersions.id, fileId: fileVersions.fileId, version: fileVersions.version })
    .from(fileVersions)
    .where(inArray(fileVersions.id, items.map((i) => i.fileVersionId)));
  const versionNo = new Map(versions.map((v) => [v.id, v.version]));
  const newest = new Map<string, ItemRow>();
  for (const it of items) {
    const cur = newest.get(it.fileId);
    if (!cur || (versionNo.get(it.fileVersionId) ?? 0) > (versionNo.get(cur.fileVersionId) ?? 0)) newest.set(it.fileId, it);
  }
  const kept = new Set([...newest.values()].map((i) => i.id));
  await finish(db, items.filter((i) => !kept.has(i.id)).map((i) => i.id), "skipped", "superseded");

  const groups = new Map<string, ItemRow[]>();
  for (const it of items.filter((i) => kept.has(i.id))) {
    const initiator = rule.initiator === "owner" || !it.actorId ? rule.ownerId : it.actorId;
    groups.set(initiator, [...(groups.get(initiator) ?? []), it]);
  }
  for (const [initiatorId, group] of groups) await startGroup(deps, rule, initiatorId, group);
}

async function refuse(db: Db, rule: AutoReviewRuleRow, initiatorId: string, group: ItemRow[], reason: string, status: "denied" | "failed") {
  await finish(db, group.map((i) => i.id), status, reason);
  await audit(db, {
    projectId: rule.projectId,
    userId: initiatorId,
    action: status === "denied" ? "auto_review.denied" : "auto_review.failed",
    targetType: "auto_review_rule",
    targetId: rule.id,
    details: { rule: rule.name, files: group.length, fileIds: group.map((i) => i.fileId), reason },
  });
  await notify(db, [rule.ownerId], {
    projectId: rule.projectId,
    kind: status === "denied" ? "auto_review.denied" : "auto_review.failed",
    title: msg(status === "denied" ? "workflow:autoReview.notifications.denied" : "workflow:autoReview.notifications.failed", {
      rule: rule.name,
      count: group.length,
    }),
    body: reason,
    link: `/projects/${rule.projectId}/settings?sekme=otomatik-inceleme`,
  });
}

async function startGroup(deps: AutoReviewJobDeps, rule: AutoReviewRuleRow, initiatorId: string, group: ItemRow[]) {
  const { db } = deps;
  const user = await authUser(db, initiatorId);
  const lang = user?.language ?? DEFAULT_LANGUAGE;
  let a: ProjectAccess;
  try {
    if (!user) throw new HttpError(404, "not_found", msg("workflow:autoReview.errors.initiatorMissing"));
    a = await projectAccess(db, rule.projectId, user);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return refuse(db, rule, initiatorId, group, render(lang, msg("workflow:autoReview.errors.initiatorNotMember")), "denied");
  }
  if (!projectModules(a.project).reviews)
    return refuse(db, rule, initiatorId, group, render(lang, msg("workflow:autoReview.errors.reviewsOff")), "failed");

  const tree = await FolderTree.load(db, rule.projectId);
  const rows = await db
    .select({ f: files, v: fileVersions })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(inArray(fileVersions.id, group.map((i) => i.fileVersionId)));
  const byVersion = new Map(rows.map((r) => [r.v.id, r]));
  const gone: ItemRow[] = [];
  const denied: ItemRow[] = [];
  const allowed: ItemRow[] = [];
  for (const it of group) {
    const r = byVersion.get(it.fileVersionId);
    if (!r || r.f.deletedAt || !tree.byId.has(r.f.folderId)) gone.push(it);
    else if (!can(tree.permission(a.principal, r.f.folderId).level, "view") || tree.fileRestricted(a.principal, r.f, "hideFromOthers")) denied.push(it);
    else allowed.push(it);
  }
  await finish(db, gone.map((i) => i.id), "skipped", "deleted");
  if (denied.length) {
    const names = denied.map((i) => byVersion.get(i.fileVersionId)!.f.name).join(", ");
    await refuse(db, rule, initiatorId, denied, render(lang, msg("workflow:autoReview.errors.noViewPermission", { user: user!.name, files: names })), "denied");
  }
  if (!allowed.length) return;

  const [template] = await db.select().from(workflowTemplates).where(eq(workflowTemplates.id, rule.templateId));
  const first = byVersion.get(allowed[0]!.fileVersionId)!;
  const standards = new StandardCache(db, tree);
  const title = renderAutoReviewTitle(rule.titlePattern ?? "", {
    files: allowed.map((i) => byVersion.get(i.fileVersionId)!.f.name),
    folder: tree.displayName(first.f.folderId, lang),
    date: new Date(),
    rule: rule.name,
    fields: fileFieldValues(first.f.name, first.f.attributes, await standards.get(first.f.folderId)),
  });
  const name = title || (template?.chainConfig?.namePattern ? null : rule.name);
  const ids = allowed.map((i) => i.id);
  try {
    const { review } = await startReview(
      { db, jobs: deps.jobs, lang },
      a,
      { templateId: rule.templateId, versionIds: allowed.map((i) => i.fileVersionId), name, note: null },
      {
        auditDetails: { autoReviewRuleId: rule.id, autoReviewRule: rule.name },
        inTx: async (tx, rev) => {
          const done = await tx
            .update(autoReviewItems)
            .set({ status: "started", reviewId: rev.id, doneAt: new Date(), error: null })
            .where(and(inArray(autoReviewItems.id, ids), eq(autoReviewItems.status, "pending")))
            .returning({ id: autoReviewItems.id });
          if (done.length !== ids.length) throw new AlreadyStarted();
        },
      },
    );
    await audit(db, {
      projectId: rule.projectId,
      userId: initiatorId,
      action: "auto_review.started",
      targetType: "review",
      targetId: review.id,
      details: {
        rule: rule.name,
        ruleId: rule.id,
        files: allowed.length,
        events: [...new Set(allowed.map((i) => i.event))],
        initiator: rule.initiator,
      },
    });
  } catch (err) {
    if (err instanceof AlreadyStarted) return;
    if (!(err instanceof HttpError)) throw err;
    // A start the template refuses (assignees not resolved, transition not allowed …): not retried.
    const problems = Array.isArray(err.details) && err.details.every((d) => typeof d === "string") ? (err.details as string[]).join(" ") : null;
    await refuse(db, rule, initiatorId, allowed, problems ?? err.messageIn(lang), err.status === 403 ? "denied" : "failed");
  }
}

/** The write path's event of a stored version (afterVersionAdded). */
export function uploadEvent(version: number, details: Record<string, unknown>): AutoReviewEvent {
  if (details.copiedFromFileId) return "copy";
  return version === 1 ? "upload" : "version";
}
