import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, max, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { IssueCommentDto, IssueDto, IssueFieldValue, IssuePin, IssuePriority, IssueViewpoint, TemplateIssueField } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { isUuid, projectAccess, userNames, type ProjectAccess } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import type { Db } from "../../db/index.js";
import { auditLog, issueComments, issuePhotos, issueViewpoints, issueWatchers, issues, locationLinks, projectMembers, projectRoles, workLinks } from "../../db/schema.js";
import { notify } from "../../workflow/service.js";
import { badRequest, conflict, forbidden, notFound } from "../../core/platform/http.js";
import { requireModule } from "../../projects/modules.js";
import { requireProjectCompanies } from "../../projects/companies.js";
import { viewerStateFields, viewpointBcfFields, viewpointCameraSchema } from "../../bcf/viewpoint-schema.js";
import { issueViewpointList } from "../../bcf/topics.js";
import { DEFAULT_LANGUAGE, msg, render } from "../../i18n/index.js";
import { issueListRoutes } from "./issue-list.js";

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const viewpointSchema = z.object({
  camera: viewpointCameraSchema,
  fileVersionIds: z.array(z.string().uuid()).max(100),
  selection: z.array(z.string().max(64)).max(5000).optional(),
  snapshot: z
    .string()
    .max(4_000_000)
    .refine((s) => /^data:image\/(png|jpeg);base64,/.test(s), render(DEFAULT_LANGUAGE, msg("coordination:errors.snapshotFormat")))
    .optional(),
  ...viewerStateFields,
  ...viewpointBcfFields,
});
const pinSchema = z.object({
  position: vec3,
  fileVersionId: z.string().uuid().optional(),
  globalId: z.string().max(64).optional(),
});
const statusSchema = z.enum(["open", "in_progress", "in_review", "closed"]);
const prioritySchema = z.enum(["low", "normal", "high", "critical"]);

const issueFields = {
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(10000).nullable().optional(),
  priority: prioritySchema.optional(),
  type: z.string().trim().max(100).nullable().optional(),
  assigneeUserId: z.string().uuid().nullable().optional(),
  assigneeCompanyId: z.string().uuid().nullable().optional(),
  assigneeRoleId: z.string().uuid().nullable().optional(),
  rootCause: z.string().trim().max(2000).nullable().optional(),
  /** Values of the project's custom issue fields, by field name (checked against settings.issueFields). */
  customFields: z.record(z.string().max(100), z.union([z.string().max(1000), z.number(), z.boolean(), z.null()])).optional(),
  /** Followers (project members): replaces the list on update. */
  watcherUserIds: z.array(z.string().uuid()).max(50).optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  viewpoint: viewpointSchema.nullable().optional(),
  pin: pinSchema.nullable().optional(),
  // BCF topic fields.
  labels: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  stage: z.string().trim().max(100).nullable().optional(),
  referenceLinks: z.array(z.string().trim().min(1).max(2000)).max(50).optional(),
};

/** A saved viewpoint always has a BCF GUID: a new one when the client sent none (viewpoints are immutable in BCF). */
function withGuid<T extends { viewpoint?: IssueViewpoint | null }>(body: T): T {
  if (body.viewpoint && !body.viewpoint.guid) return { ...body, viewpoint: { ...body.viewpoint, guid: randomUUID() } };
  return body;
}

/**
 * "Assigned to me", the same rule as Bugün (workflow/routes/hub.ts, #206): to me, or to my company
 * in the project while no person is set.
 */
function assignedTo(a: ProjectAccess): SQL {
  const companyId = a.principal.companyId ?? null;
  const mine = eq(issues.assigneeUserId, a.user.id);
  return companyId ? or(mine, and(isNull(issues.assigneeUserId), eq(issues.assigneeCompanyId, companyId)))! : mine;
}

export async function issueRoutes(api: FastifyInstance, deps: AppDeps) {
  const { db, storage } = deps;
  await issueListRoutes(api, deps);
  api.get<{ Params: { pid: string }; Querystring: { status?: string; assignedToMe?: string } }>(
    "/projects/:pid/issues",
    async (req) => {
      const a = await projectAccess(db, req.params.pid, req.user!);
      const status = req.query.status ? statusSchema.parse(req.query.status) : undefined;
      const rows = await db
        .select()
        .from(issues)
        .where(
          and(
            eq(issues.projectId, a.project.id),
            status ? eq(issues.status, status) : undefined,
            req.query.assignedToMe === "1" ? assignedTo(a) : undefined,
          ),
        )
        .orderBy(desc(issues.number));
      const names = await userNames(db, rows.flatMap((r) => [r.createdBy, r.assigneeUserId]));
      const extra = await extraViewpointCounts(db, rows.map((r) => r.id));
      // Snapshots are large; the list omits them.
      return rows.map((r) => toIssueDto(r, names, { withSnapshot: false, extraViewpoints: extra.get(r.id) ?? 0 }));
    },
  );

  api.post<{ Params: { pid: string } }>("/projects/:pid/issues", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireModule(a, "issues");
    const { watcherUserIds, ...body } = withGuid(z.object(issueFields).parse(req.body));
    await checkAssignee(a.project.id, body.assigneeUserId);
    await requireProjectCompanies(db, a, [body.assigneeCompanyId]);
    await checkRole(a.project.id, body.assigneeRoleId);
    await checkWatchers(a.project.id, watcherUserIds);
    const customFields = checkCustomFields(a.project.settings?.issueFields, body.customFields, { isNew: true });
    const row = await insertIssue(db, a.project.id, a.user.id, { ...body, customFields });
    if (watcherUserIds?.length) {
      await setWatchers(row.id, watcherUserIds, a.user.id);
      await notifyWatchers(a.project.id, row, watcherUserIds.filter((u) => u !== a.user.id), "issue.watching", a.user.id);
    }
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.created",
      targetType: "issue",
      targetId: row.id,
      details: { number: row.number, title: row.title, ...(watcherUserIds?.length ? { watchers: watcherUserIds } : {}) },
    });
    return { ...toIssueDto(row, await userNames(db, [row.createdBy, row.assigneeUserId])), watcherUserIds: watcherUserIds ?? [] };
  });

  api.get<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const row = await loadIssue(a.project.id, req.params.iid);
    const extra = await extraViewpointCounts(db, [row.id]);
    return {
      ...toIssueDto(row, await userNames(db, [row.createdBy, row.assigneeUserId]), { extraViewpoints: extra.get(row.id) ?? 0 }),
      watcherUserIds: await watchersOf(row.id),
    };
  });

  /** Every viewpoint of an issue, primary first, with snapshots (issue detail, viewer ?issue=…&vp=…). */
  api.get<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid/viewpoints", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const row = await loadIssue(a.project.id, req.params.iid);
    return issueViewpointList(db, row);
  });

  api.patch<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const row = await loadIssue(a.project.id, req.params.iid);
    const allowed = a.isProjectAdmin || row.createdBy === a.user.id || row.assigneeUserId === a.user.id;
    if (!allowed) throw forbidden(msg("coordination:errors.issueEditRole"));
    // An edit made offline carries the version it was made on: if the issue changed meanwhile the
    // client is told (409 with the current issue) and chooses (apps/web/src/offline).
    const { expectedUpdatedAt } = z.object({ expectedUpdatedAt: z.string().datetime({ offset: true }).optional() }).parse(req.body ?? {});
    if (expectedUpdatedAt && row.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
      const names = await userNames(db, [row.createdBy, row.assigneeUserId]);
      throw conflict(msg("coordination:errors.issueChanged"), { current: toIssueDto(row, names) });
    }
    const { watcherUserIds, customFields: customIn, ...body } = withGuid(
      z.object({ ...issueFields, title: issueFields.title.optional(), status: statusSchema.optional() }).parse(req.body),
    );
    await checkAssignee(a.project.id, body.assigneeUserId);
    await requireProjectCompanies(db, a, [body.assigneeCompanyId]);
    await checkRole(a.project.id, body.assigneeRoleId);
    await checkWatchers(a.project.id, watcherUserIds);
    const customFields = customIn ? checkCustomFields(a.project.settings?.issueFields, customIn, { existing: row.customFields }) : undefined;
    // An imported assignee without a member match is dropped once someone sets the assignee here.
    const importedFrom =
      body.assigneeUserId !== undefined && row.importedFrom?.assignedTo ? { ...row.importedFrom, assignedTo: undefined } : undefined;
    const [updated] = await db
      .update(issues)
      .set({ ...body, ...(customFields && { customFields }), ...(importedFrom && { importedFrom }), modifiedBy: a.user.id, updatedAt: new Date() })
      .where(eq(issues.id, row.id))
      .returning();
    if (watcherUserIds) {
      const before = await watchersOf(row.id);
      await setWatchers(row.id, watcherUserIds, a.user.id);
      await notifyWatchers(a.project.id, row, watcherUserIds.filter((u) => !before.includes(u) && u !== a.user.id), "issue.watching", a.user.id);
    }
    if (body.status && body.status !== row.status)
      await notifyWatchers(a.project.id, updated!, (await watchersOf(row.id)).filter((u) => u !== a.user.id), "issue.status", a.user.id);
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.updated",
      targetType: "issue",
      targetId: row.id,
      details: { number: row.number, ...withoutBlobs(body), ...(customFields && { customFields }), ...(watcherUserIds && { watchers: watcherUserIds }) },
    });
    return {
      ...toIssueDto(updated!, await userNames(db, [updated!.createdBy, updated!.assigneeUserId])),
      watcherUserIds: await watchersOf(row.id),
    };
  });

  /**
   * Deletes an issue with its comments, viewpoints and document links; its location and the links
   * from works to it go too, model markups keep their drawing without the issue. Project
   * administrators and the creator; the audit entry keeps number, title and status.
   */
  api.delete<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireModule(a, "issues");
    const row = await loadIssue(a.project.id, req.params.iid);
    if (!a.isProjectAdmin && row.createdBy !== a.user.id) throw forbidden(msg("coordination:errors.issueDeleteRole"));
    const removed = await db.transaction(async (tx) => {
      const [{ n: comments } = { n: 0 }] = await tx.select({ n: count() }).from(issueComments).where(eq(issueComments.issueId, row.id));
      const works = await tx
        .delete(workLinks)
        .where(and(eq(workLinks.kind, "issue"), eq(workLinks.targetId, row.id)))
        .returning({ id: workLinks.id });
      await tx.delete(locationLinks).where(and(eq(locationLinks.kind, "issue"), eq(locationLinks.targetId, row.id), eq(locationLinks.projectId, a.project.id)));
      await tx.delete(issues).where(eq(issues.id, row.id));
      return { comments: Number(comments), workLinks: works.length };
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.deleted",
      targetType: "issue",
      targetId: row.id,
      details: { number: row.number, title: row.title, status: row.status, guid: row.guid, ...removed },
    });
    return { ok: true };
  });

  api.get<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid/comments", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const issue = await loadIssue(a.project.id, req.params.iid);
    const rows = await db
      .select()
      .from(issueComments)
      .where(eq(issueComments.issueId, issue.id))
      .orderBy(asc(issueComments.createdAt));
    const names = await userNames(db, rows.map((r) => r.authorId));
    return rows.map((r) => toCommentDto(r, names.get(r.authorId)));
  });

  api.post<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid/comments", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const issue = await loadIssue(a.project.id, req.params.iid);
    const body = z.object({ body: z.string().trim().min(1).max(10000), viewpointGuid: z.string().uuid().nullable().optional() }).parse(req.body);
    const id = randomUUID();
    const [row] = await db
      .insert(issueComments)
      .values({ id, guid: id, issueId: issue.id, authorId: a.user.id, body: body.body, viewpointGuid: body.viewpointGuid ?? null })
      .returning();
    await db.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, issue.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.commented",
      targetType: "issue",
      targetId: issue.id,
      details: { number: issue.number },
    });
    await notifyWatchers(a.project.id, issue, (await watchersOf(issue.id)).filter((u) => u !== a.user.id), "issue.commented", a.user.id);
    return toCommentDto(row!, a.user.name);
  });

  const PHOTO_MAX = 6 * 1024 * 1024;
  const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

  api.get<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid/photos", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const issue = await loadIssue(a.project.id, req.params.iid);
    const rows = await db.select().from(issuePhotos).where(eq(issuePhotos.issueId, issue.id)).orderBy(asc(issuePhotos.createdAt));
    return rows.map((r) => ({ id: r.id, mime: r.mime, size: r.size, createdBy: r.createdBy, createdAt: r.createdAt.toISOString() }));
  });

  /** A photo (data URL, the browser shrinks camera pictures first); whoever may edit the issue may add one. */
  api.post<{ Params: { pid: string; iid: string } }>("/projects/:pid/issues/:iid/photos", { bodyLimit: Math.ceil(PHOTO_MAX * 1.45) }, async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireModule(a, "issues");
    const issue = await loadIssue(a.project.id, req.params.iid);
    if (!(a.isProjectAdmin || issue.createdBy === a.user.id || issue.assigneeUserId === a.user.id)) throw forbidden(msg("coordination:errors.issueEditRole"));
    const body = z.object({ dataUrl: z.string().max(PHOTO_MAX * 1.4) }).parse(req.body);
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.dataUrl);
    if (!m || !PHOTO_TYPES.has(m[1]!)) throw badRequest(msg("coordination:errors.photoFormat"));
    const bytes = Buffer.from(m[2]!, "base64");
    if (!bytes.length || bytes.length > PHOTO_MAX) throw badRequest(msg("coordination:errors.photoFormat"));
    const obj = await storage.putBytes(bytes, `projects/${a.project.id}/issue-photos`);
    const [row] = await db
      .insert(issuePhotos)
      .values({ issueId: issue.id, storageKey: obj.key, mime: m[1]!, size: bytes.length, createdBy: a.user.id })
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.photo_added",
      targetType: "issue",
      targetId: issue.id,
      details: { number: issue.number, photoId: row!.id },
    });
    return { id: row!.id, mime: row!.mime, size: row!.size, createdBy: row!.createdBy, createdAt: row!.createdAt.toISOString() };
  });

  api.get<{ Params: { pid: string; iid: string; photoId: string } }>("/projects/:pid/issues/:iid/photos/:photoId", async (req, reply) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const issue = await loadIssue(a.project.id, req.params.iid);
    if (!isUuid(req.params.photoId)) throw notFound(msg("coordination:entities.photo"));
    const [row] = await db.select().from(issuePhotos).where(and(eq(issuePhotos.id, req.params.photoId), eq(issuePhotos.issueId, issue.id)));
    if (!row) throw notFound(msg("coordination:entities.photo"));
    return reply.header("content-type", row.mime).header("cache-control", "private, max-age=3600").send(storage.get(row.storageKey));
  });

  api.delete<{ Params: { pid: string; iid: string; photoId: string } }>("/projects/:pid/issues/:iid/photos/:photoId", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const issue = await loadIssue(a.project.id, req.params.iid);
    if (!isUuid(req.params.photoId)) throw notFound(msg("coordination:entities.photo"));
    const [row] = await db.select().from(issuePhotos).where(and(eq(issuePhotos.id, req.params.photoId), eq(issuePhotos.issueId, issue.id)));
    if (!row) throw notFound(msg("coordination:entities.photo"));
    if (!a.isProjectAdmin && row.createdBy !== a.user.id) throw forbidden(msg("coordination:errors.issueEditRole"));
    await db.delete(issuePhotos).where(eq(issuePhotos.id, row.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.photo_removed",
      targetType: "issue",
      targetId: issue.id,
      details: { number: issue.number, photoId: row.id },
    });
    return { ok: true };
  });

  async function loadIssue(projectId: string, iid: string) {
    if (!isUuid(iid)) throw notFound(msg("coordination:entities.issue"));
    const [row] = await db.select().from(issues).where(and(eq(issues.id, iid), eq(issues.projectId, projectId)));
    if (!row) throw notFound(msg("coordination:entities.issue"));
    return row;
  }

  async function checkRole(projectId: string, roleId: string | null | undefined) {
    if (!roleId) return;
    const [r] = await db.select({ id: projectRoles.id }).from(projectRoles).where(and(eq(projectRoles.id, roleId), eq(projectRoles.projectId, projectId)));
    if (!r) throw badRequest(msg("coordination:errors.roleNotInProject"));
  }

  async function checkWatchers(projectId: string, userIds: string[] | undefined) {
    if (!userIds?.length) return;
    const found = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), inArray(projectMembers.userId, userIds)));
    if (found.length !== new Set(userIds).size) throw badRequest(msg("coordination:errors.watcherNotMember"));
  }

  async function watchersOf(issueId: string): Promise<string[]> {
    const rows = await db.select({ userId: issueWatchers.userId }).from(issueWatchers).where(eq(issueWatchers.issueId, issueId));
    return rows.map((r) => r.userId);
  }

  async function setWatchers(issueId: string, userIds: string[], by: string) {
    const want = [...new Set(userIds)];
    await db.transaction(async (tx) => {
      await tx.delete(issueWatchers).where(eq(issueWatchers.issueId, issueId));
      if (want.length) await tx.insert(issueWatchers).values(want.map((userId) => ({ issueId, userId, addedBy: by })));
    });
  }

  async function notifyWatchers(projectId: string, issue: { id: string; number: number; title: string }, userIds: string[], kind: string, _by: string) {
    if (!userIds.length) return;
    const key = kind === "issue.watching" ? "watching" : kind === "issue.status" ? "status" : "commented";
    await notify(db, userIds, {
      projectId,
      kind,
      title: msg(`coordination:notifications.${key}`, { number: issue.number, title: issue.title }),
      link: `/projects/${projectId}/issues/${issue.id}`,
    }).catch(() => undefined);
  }

  async function checkAssignee(projectId: string, userId: string | null | undefined) {
    if (!userId) return;
    const [m] = await db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
    if (!m) throw badRequest(msg("coordination:errors.assigneeNotMember"));
  }
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Next issue number of a project. Numbers of deleted issues are not given again: their audit
 * entries, exported BCF files and correspondence keep referring to them.
 */
export async function nextIssueNumber(db: Db | Tx, projectId: string): Promise<number> {
  const [m] = await db.select({ n: max(issues.number) }).from(issues).where(eq(issues.projectId, projectId));
  const [d] = await db
    .select({ n: sql<number | string | null>`max((${auditLog.details}->>'number')::int)` })
    .from(auditLog)
    .where(and(eq(auditLog.projectId, projectId), eq(auditLog.action, "issue.deleted")));
  return Math.max(m?.n ?? 0, Number(d?.n ?? 0)) + 1;
}

/** Inserts an issue with the next project number (also used by clash groups → issue). */
export async function insertIssue(
  db: Db,
  projectId: string,
  userId: string,
  body: {
    title: string;
    description?: string | null;
    priority?: IssuePriority;
    type?: string | null;
    assigneeUserId?: string | null;
    assigneeCompanyId?: string | null;
    assigneeRoleId?: string | null;
    rootCause?: string | null;
    customFields?: Record<string, IssueFieldValue>;
    dueDate?: string | null;
    viewpoint?: IssueViewpoint | null;
    pin?: IssuePin | null;
    labels?: string[];
    stage?: string | null;
    referenceLinks?: string[];
  },
) {
  // The BCF topic GUID of an issue created here is its id; its viewpoint gets a GUID too.
  const id = randomUUID();
  const viewpoint = body.viewpoint ? { ...body.viewpoint, guid: body.viewpoint.guid ?? randomUUID() } : null;
  return db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(issues)
      .values({
        id,
        guid: id,
        projectId,
        number: await nextIssueNumber(tx, projectId),
        title: body.title,
        description: body.description ?? null,
        priority: body.priority ?? "normal",
        type: body.type ?? null,
        assigneeUserId: body.assigneeUserId ?? null,
        assigneeCompanyId: body.assigneeCompanyId ?? null,
        assigneeRoleId: body.assigneeRoleId ?? null,
        rootCause: body.rootCause ?? null,
        customFields: body.customFields ?? {},
        dueDate: body.dueDate ?? null,
        viewpoint,
        pin: body.pin ?? null,
        labels: body.labels ?? [],
        stage: body.stage ?? null,
        referenceLinks: body.referenceLinks ?? [],
        createdBy: userId,
      })
      .returning();
    return inserted!;
  });
}

/** Keeps the values of the project's defined fields; a value must match the field type (list: one of its options). */
/**
 * Checks custom field values against the project's fields (type, list options, active, required)
 * and returns the values to store. On update (`existing`) the result is the merged map; a value of an
 * inactive field can be kept or cleared but not changed. Required fields need a value on a new issue
 * and cannot be cleared later.
 */
export function checkCustomFields(
  defs: readonly TemplateIssueField[] | undefined,
  values: Record<string, IssueFieldValue> | undefined,
  opts: { isNew?: boolean; existing?: Record<string, IssueFieldValue> } = {},
): Record<string, IssueFieldValue> | undefined {
  if (!values && !opts.isNew) return undefined;
  const base = opts.existing ?? {};
  const out: Record<string, IssueFieldValue> = { ...base };
  for (const [name, v] of Object.entries(values ?? {})) {
    const def = defs?.find((d) => d.name === name);
    if (!def) throw badRequest(msg("coordination:errors.customFieldUnknown", { name }));
    if (v === null || v === "") {
      out[name] = null;
      continue;
    }
    const ok =
      def.type === "number"
        ? typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))
        : def.type === "date"
          ? typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)
          : def.type === "list"
            ? typeof v === "string" && !!def.options?.includes(v)
            : def.type === "checkbox"
              ? typeof v === "boolean"
              : typeof v === "string";
    if (!ok) throw badRequest(msg("coordination:errors.customFieldInvalid", { name }));
    const value = def.type === "number" ? Number(v) : v;
    if (def.active === false && value !== base[name]) throw badRequest(msg("coordination:errors.customFieldInactive", { name }));
    out[name] = value;
  }
  for (const def of defs ?? []) {
    if (!def.required || def.active === false || def.type === "checkbox") continue;
    const v = out[def.name];
    const empty = v === undefined || v === null || (typeof v === "string" && !v.trim());
    // New issue: every required field; update: only a field this request touches.
    if (empty && (opts.isNew || (values && def.name in values))) throw badRequest(msg("coordination:errors.customFieldRequired", { name: def.name }));
  }
  return out;
}

function withoutBlobs<T extends { viewpoint?: unknown }>(body: T) {
  const { viewpoint, ...rest } = body;
  return { ...rest, viewpoint: viewpoint === undefined ? undefined : viewpoint ? "(güncellendi)" : null }; // i18n-ok: audit detail (data)
}

export function toIssueDto(
  r: typeof issues.$inferSelect,
  names: Map<string, string>,
  opts: { withSnapshot?: boolean; extraViewpoints?: number } = {},
): IssueDto {
  const viewpoint =
    r.viewpoint && opts.withSnapshot === false ? { ...r.viewpoint, snapshot: undefined } : r.viewpoint;
  return {
    id: r.id,
    projectId: r.projectId,
    number: r.number,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    type: r.type,
    assigneeUserId: r.assigneeUserId,
    assigneeCompanyId: r.assigneeCompanyId,
    assigneeRoleId: r.assigneeRoleId,
    rootCause: r.rootCause,
    customFields: r.customFields,
    // Also when the person is no longer a project member (the member list would not name them).
    ...(r.assigneeUserId && names.has(r.assigneeUserId) && { assigneeName: names.get(r.assigneeUserId) }),
    dueDate: r.dueDate,
    createdBy: r.createdBy,
    createdByName: names.get(r.createdBy),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    viewpoint,
    pin: r.pin,
    guid: r.guid,
    labels: r.labels,
    stage: r.stage,
    referenceLinks: r.referenceLinks,
    ...(opts.extraViewpoints !== undefined && { extraViewpointCount: opts.extraViewpoints }),
    importedFrom: r.importedFrom ?? null,
  };
}

export function toCommentDto(r: typeof issueComments.$inferSelect, authorName: string | undefined): IssueCommentDto {
  return {
    id: r.id,
    issueId: r.issueId,
    authorId: r.authorId,
    authorName,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    guid: r.guid,
    viewpointGuid: r.viewpointGuid,
    importedAuthor: r.importedAuthor,
  };
}

/** Number of viewpoints after the primary one, per issue. */
async function extraViewpointCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ issueId: issueViewpoints.issueId, n: count() })
    .from(issueViewpoints)
    .where(inArray(issueViewpoints.issueId, ids))
    .groupBy(issueViewpoints.issueId);
  return new Map(rows.map((r) => [r.issueId, Number(r.n)]));
}
