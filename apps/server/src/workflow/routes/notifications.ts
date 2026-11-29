import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { EMAIL_NOTIFY_TYPES, type MyTaskDto, type NotificationDto, type NotificationProjectCount } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { isUuid, type AuthUser } from "../../core/security/access.js";
import type { Db } from "../../db/index.js";
import { notifications, projectMembers, projects, reviews, workRevisions, workflowActions, workflowInstances, works } from "../../db/schema.js";
import { SUBJECT_WORK_REVISION } from "../../works/participants.js";
import { workLink } from "../../works/service.js";
import { badRequest, notFound } from "../../core/platform/http.js";
import { msg, renderStored, requestLanguage } from "../../i18n/index.js";
import { MAIL_KINDS } from "../notification-mail.js";
import { isAssignee } from "../../workflow/engine.js";
import { SUBJECT_REVIEW, reviewLink } from "../../workflow/reviews.js";
import { actorFor, withRoleIds } from "../../workflow/service.js";
import { submittedNow } from "../review-access.js";
import { openDelegateSteps, userNameMap } from "../delegation.js";
import { activeModules } from "../../app/modules.js";

/** Filters of the notification list (GET /notifications, POST /notifications/read-all). */
const listFilter = z.object({
  /** A project id, or "none" for notifications that belong to no project. */
  project: z.union([z.literal("none"), z.string().uuid()]).optional(),
  /** "unread" / "read"; `unread=1` is the older spelling of state=unread. */
  state: z.enum(["unread", "read"]).optional(),
  unread: z.literal("1").optional(),
  /** Preference group of the kind (the e-mail types), or "other" for every kind outside them. */
  type: z.enum([...EMAIL_NOTIFY_TYPES, "other"]).optional(),
});
type ListFilter = z.infer<typeof listFilter>;

function filterWhere(userId: string, f: ListFilter): SQL | undefined {
  const kindsOf = (type: string) => Object.keys(MAIL_KINDS).filter((k) => MAIL_KINDS[k] === type);
  return and(
    eq(notifications.userId, userId),
    f.project === "none" ? isNull(notifications.projectId) : f.project ? eq(notifications.projectId, f.project) : undefined,
    f.state === "unread" || f.unread === "1" ? isNull(notifications.readAt) : f.state === "read" ? isNotNull(notifications.readAt) : undefined,
    f.type === "other"
      ? notInArray(notifications.kind, Object.keys(MAIL_KINDS))
      : f.type
        ? kindsOf(f.type).length
          ? inArray(notifications.kind, kindsOf(f.type))
          : sql`false`
        : undefined,
  );
}

function parseFilter(q: unknown): ListFilter {
  const r = listFilter.safeParse(q);
  if (!r.success) throw badRequest(msg("workflow:errors.notificationFilter"));
  return r.data;
}

export async function notificationRoutes(api: FastifyInstance, { db }: AppDeps) {
  /**
   * The caller's notifications, unread first, newest first; filters (project, state, type) and
   * paging (limit, offset). Each row carries its project's code and name.
   */
  api.get<{ Querystring: Record<string, string | undefined> }>("/notifications", async (req) => {
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit ?? undefined);
    const offset = z.coerce.number().int().min(0).max(100_000).default(0).parse(req.query.offset ?? undefined);
    const f = parseFilter({ project: req.query.project, state: req.query.state, unread: req.query.unread, type: req.query.type });
    const rows = await db
      .select({ n: notifications, code: projects.code, name: projects.name })
      .from(notifications)
      .leftJoin(projects, eq(projects.id, notifications.projectId))
      .where(filterWhere(req.user!.id, f))
      .orderBy(sql`${notifications.readAt} IS NOT NULL`, desc(notifications.createdAt), desc(notifications.id))
      .limit(limit)
      .offset(offset);
    const lang = requestLanguage(req);
    return rows.map((r) => toNotificationDto(r.n, lang, r.code, r.name));
  });

  /** Unread count; with `byProject=1` also per project (projects with unread notifications only). */
  api.get<{ Querystring: { byProject?: string } }>("/notifications/count", async (req) => {
    const rows = await db
      .select({ projectId: notifications.projectId, code: projects.code, name: projects.name, n: sql<number>`count(*)::int` })
      .from(notifications)
      .leftJoin(projects, eq(projects.id, notifications.projectId))
      .where(and(eq(notifications.userId, req.user!.id), isNull(notifications.readAt)))
      .groupBy(notifications.projectId, projects.code, projects.name);
    const unread = rows.reduce((sum, r) => sum + r.n, 0);
    if (req.query.byProject !== "1") return { unread };
    const byProject: NotificationProjectCount[] = rows
      .map((r) => ({ projectId: r.projectId, projectCode: r.code ?? null, projectName: r.name ?? null, unread: r.n }))
      .sort((a, b) => b.unread - a.unread || (a.projectCode ?? "").localeCompare(b.projectCode ?? ""));
    return { unread, byProject };
  });

  api.post<{ Params: { id: string } }>("/notifications/:id/read", async (req) => {
    if (!isUuid(req.params.id)) throw notFound(msg("workflow:entities.notification"));
    const [row] = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, req.params.id), eq(notifications.userId, req.user!.id)))
      .returning();
    if (!row) throw notFound(msg("workflow:entities.notification"));
    const [p] = row.projectId ? await db.select({ code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, row.projectId)) : [];
    return toNotificationDto(row, requestLanguage(req), p?.code, p?.name);
  });

  /** Marks the caller's unread notifications read; the list filters (query string) narrow it. */
  api.post<{ Querystring: Record<string, string | undefined> }>("/notifications/read-all", async (req) => {
    const f = parseFilter({ project: req.query.project, type: req.query.type });
    const rows = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(filterWhere(req.user!.id, f), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { ok: true, marked: rows.length };
  });

  /** Open workflow steps assigned to the caller, across projects ("Görevlerim"). */
  api.get("/my-tasks", async (req) => myTasksFor(db, req.user!));
}

/**
 * Open workflow steps (reviews, work steps, form steps) assigned to the user, across the user's
 * projects or in one project (project "Bugün").
 */
export async function myTasksFor(db: Db, user: AuthUser, onlyProjectId?: string): Promise<MyTaskDto[]> {
  const memberships = await withRoleIds(
    db,
    await db.select().from(projectMembers).where(eq(projectMembers.userId, user.id)),
  );
  const projectRows = (user.isAdmin
    ? await db.select().from(projects).where(eq(projects.archived, false))
    : memberships.length
      ? await db
          .select()
          .from(projects)
          .where(
            and(
              inArray(
                projects.id,
                memberships.map((m) => m.projectId),
              ),
              eq(projects.archived, false),
            ),
          )
      : []
  ).filter((p) => !onlyProjectId || p.id === onlyProjectId);
  if (!projectRows.length) return [];
  const rows = await db
    .select({ i: workflowInstances, r: reviews })
    .from(workflowInstances)
    .innerJoin(
      reviews,
      and(eq(workflowInstances.subjectType, SUBJECT_REVIEW), eq(reviews.id, workflowInstances.subjectId)),
    )
    .where(
      and(
        inArray(
          workflowInstances.projectId,
          projectRows.map((p) => p.id),
        ),
        eq(workflowInstances.status, "running"),
        // Imported reviews (#208) are not tasks here: their steps are taken in the source system.
        isNull(reviews.external),
      ),
    )
    .orderBy(asc(workflowInstances.stepDueAt));
  const done = await submittedNow(
    db,
    rows.map((x) => x.i),
    user.id,
  );
  const now = Date.now();
  const tasks: MyTaskDto[] = [];
  // Steps the user answers as a delegate ("vekâleten", #190), with the person's name.
  const delegated = await openDelegateSteps(db, rows.map((x) => x.i), user.id);
  const workRowsAll = await workStepRows(db, projectRows.map((p) => p.id));
  const delegatedWork = await openDelegateSteps(db, workRowsAll.map((x) => x.i), user.id);
  const delegatedNames = await userNameMap(db, [...delegated.values(), ...delegatedWork.values()].map((d) => d.forUserId));
  const behalf = (d: { forUserId: string } | undefined) => (d ? { onBehalfOf: { userId: d.forUserId, name: delegatedNames.get(d.forUserId) ?? "?" } } : {});
  for (const { i, r } of rows) {
    const member = memberships.find((m) => m.projectId === i.projectId);
    const step = i.template.steps[i.stepIndex]!;
    const own = !done.has(i.id) && isAssignee(step, actorFor(user, member, i.startedBy));
    const d = own ? undefined : delegated.get(i.id);
    if (!own && !d) continue;
    const p = projectRows.find((x) => x.id === i.projectId)!;
    tasks.push({
      projectId: p.id,
      projectCode: p.code,
      projectName: p.name,
      kind: i.kind,
      subjectId: r.id,
      number: r.number,
      name: r.name,
      stepIndex: i.stepIndex,
      stepName: step.name,
      stepDueAt: i.stepDueAt?.toISOString() ?? null,
      overdue: !!i.stepDueAt && i.stepDueAt.getTime() < now,
      link: reviewLink(p.id, r.id),
      ...behalf(d),
    });
  }
  // Work steps (RFI, submittal…) on the same engine.
  const workRows = workRowsAll;
  const answered = workRows.length
    ? await db
        .select({ instanceId: workflowActions.instanceId, stepIndex: workflowActions.stepIndex })
        .from(workflowActions)
        .where(
          and(
            inArray(workflowActions.instanceId, workRows.map((x) => x.i.id)),
            eq(workflowActions.kind, "submit"),
            eq(workflowActions.userId, user.id),
          ),
        )
    : [];
  for (const { i, w } of workRows) {
    const member = memberships.find((m) => m.projectId === i.projectId);
    const step = i.template.steps[i.stepIndex]!;
    const own = !answered.some((x) => x.instanceId === i.id && x.stepIndex === i.stepIndex) && isAssignee(step, actorFor(user, member, i.startedBy));
    const d = own ? undefined : delegatedWork.get(i.id);
    if (!own && !d) continue;
    const p = projectRows.find((x) => x.id === i.projectId)!;
    tasks.push({
      projectId: p.id,
      projectCode: p.code,
      projectName: p.name,
      kind: i.kind,
      subjectId: w.id,
      number: w.seq,
      code: w.number,
      name: w.title,
      stepIndex: i.stepIndex,
      stepName: step.name,
      stepDueAt: i.stepDueAt?.toISOString() ?? null,
      overdue: !!i.stepDueAt && i.stepDueAt.getTime() < now,
      link: workLink(p.id, w.id),
      ...behalf(d),
    });
  }
  for (const m of activeModules()) for (const source of m.taskSources ?? []) tasks.push(...(await source(db, user, projectRows, now)));
  return tasks;
}

/** Running work steps (RFI, submittal…) in the projects, earliest due first. */
async function workStepRows(db: Db, projectIds: string[]) {
  if (!projectIds.length) return [];
  return db
    .select({ i: workflowInstances, w: works })
    .from(workflowInstances)
    .innerJoin(workRevisions, and(eq(workflowInstances.subjectType, SUBJECT_WORK_REVISION), eq(workRevisions.id, workflowInstances.subjectId)))
    .innerJoin(works, eq(works.id, workRevisions.workId))
    .where(and(inArray(workflowInstances.projectId, projectIds), eq(workflowInstances.status, "running")))
    .orderBy(asc(workflowInstances.stepDueAt));
}

/**
 * Rows with `message` (key + parameters) are rendered in the reader's language; older rows, and keys
 * no longer known (a removed module), keep their stored text.
 */
export function toNotificationDto(
  r: typeof notifications.$inferSelect,
  lang: string,
  projectCode?: string | null,
  projectName?: string | null,
): NotificationDto {
  return {
    id: r.id,
    projectId: r.projectId,
    projectCode: projectCode ?? null,
    projectName: projectName ?? null,
    kind: r.kind,
    title: renderStored(lang, r.message?.title, r.title),
    body: r.message?.body ? renderStored(lang, r.message.body, r.body ?? "") : r.body,
    link: r.link,
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}
