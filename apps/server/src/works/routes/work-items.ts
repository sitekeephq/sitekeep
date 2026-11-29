import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { requireProjectCompanies } from "../../projects/companies.js";
import {
  LETTER_STATUS,
  WORK_DUE_SOON_DAYS,
  WORK_STATUS,
  canSeeWork,
  emptyLetter,
  foldTr,
  workPeople,
  validateWorkFields,
} from "@sitekeep/shared";
import type { Db } from "../../db/index.js";
import { projectAccess, userNames } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import { HttpError, badRequest, conflict, notFound } from "../../core/platform/http.js";
import { msg, requestLanguage, tFor } from "../../i18n/index.js";
import { isAssigneeDelegate, localizedWorkType } from "@sitekeep/shared";
import { projectMembers, works } from "../../db/schema.js";
import { requireWorkModule } from "../../projects/modules.js";
import { notify } from "../../workflow/service.js";
import { notifyDelegates, userNameMap, workAssigneeDelegates } from "../../workflow/delegation.js";
import { isLetterType, isOutgoingLetter, letterOf, letterPatchSchema, mergeLetter } from "../letter.js";
import {
  addDaysIso,
  addEvent,
  attachSourceFile,
  companyNames,
  createWork,
  isClosed,
  projectTypes,
  requireEdit,
  toSummary,
  todayIso,
  viewerOf,
  workLink,
} from "../service.js";
import { participantWorkIds } from "../participants.js";
import { ballCompaniesOf } from "../workflow.js";
import { sendSheetList } from "../../sheets/export.js";
import { rollupParent } from "../workflow.js";
import { readUpload } from "../intake-upload.js";
import { date, defined, fieldsSchema, linkSchema, uuid, type WorksRouteContext } from "./route-helpers.js";

function matchesView(view: string, w: typeof works.$inferSelect, t: Awaited<ReturnType<typeof projectTypes>>[number]): boolean {
  if (t.category !== "correspondence") return false;
  switch (view) {
    case "awaiting":
      return w.replyRequired && (w.status === WORK_STATUS.sent || w.status === WORK_STATUS.received);
    case "unmailed":
      return isOutgoingLetter(t) && !!w.sentAt && w.status !== LETTER_STATUS.cancelled && !letterOf(w).mailSentAt;
    case "archived":
      return w.status === LETTER_STATUS.archived;
    case "cancelled":
      return w.status === LETTER_STATUS.cancelled;
    default:
      return true;
  }
}

/** Validated `data` of a new RFI / submittal for its co-reviewers and watchers; refused on other types or non-members. */
export async function peopleDataOf(
  db: Db,
  projectId: string,
  type: Awaited<ReturnType<typeof projectTypes>>[number],
  coReviewerIds: string[] | undefined,
  watcherIds: string[] | undefined,
): Promise<Record<string, unknown> | null> {
  if (!coReviewerIds?.length && !watcherIds?.length) return null;
  if (type.category !== "rfi" && type.category !== "submittal") throw badRequest(msg("works:errors.peopleOnlyRfiSubmittal"));
  const all = [...new Set([...(coReviewerIds ?? []), ...(watcherIds ?? [])])];
  const rows = await db.select({ userId: projectMembers.userId }).from(projectMembers).where(and(eq(projectMembers.projectId, projectId), inArray(projectMembers.userId, all)));
  if (rows.length !== all.length) throw badRequest(msg("works:errors.personNotMember"));
  return { coReviewerIds: [...new Set(coReviewerIds ?? [])], watcherIds: [...new Set(watcherIds ?? [])] };
}

export function registerWorkItemRoutes(r: WorksRouteContext) {
  const { api, db, storage, deps, worksCtx } = r;

  type ListQuery = {
    type?: string;
    status?: string;
    q?: string;
    open?: string;
    due?: string;
    mine?: string;
    limit?: string;
    category?: string;
    parent?: string;
    view?: string;
    /** "hide": leave cancelled works ("iptal") out; ignored when the status filter asks for them. */
    cancelled?: string;
    /** Company whose turn it is ("Sıradaki taraf"). */
    party?: string;
    /** Responsible person ("Sorumlu"): a user id or "me". */
    assignee?: string;
  };

  /** The visible works of the caller that match the list filters, with their ball-in-court companies. */
  async function collectWorks(a: Awaited<ReturnType<typeof projectAccess>>, q: ListQuery, maxLimit = 2000) {
    const types = await projectTypes(db, a.project.id);
    const typeFilter = q.type ? q.type.split(",").filter(Boolean) : [];
    const rows = await db
      .select()
      .from(works)
      .where(and(eq(works.projectId, a.project.id), q.status ? inArray(works.status, q.status.split(",")) : undefined))
      .orderBy(desc(works.createdAt));
    const viewer = viewerOf(a);
    const today = todayIso();
    const soon = addDaysIso(today, WORK_DUE_SOON_DAYS);
    const needle = q.q?.trim() ? foldTr(q.q.trim()) : null;
    const limit = Math.min(Math.max(Number(q.limit) || 500, 1), maxLimit);
    const categories = q.category ? q.category.split(",").filter(Boolean) : [];
    const hideCancelled = q.cancelled === "hide" && !(q.status ?? "").split(",").includes(LETTER_STATUS.cancelled);
    const assignee = q.assignee === "me" ? a.user.id : q.assignee;
    const participant = await participantWorkIds(db, a, rows.filter((w) => w.workflowInstanceId && !canSeeWork(w, viewer)).map((w) => w.id));
    const found: { w: typeof works.$inferSelect; t: (typeof types)[number] }[] = [];
    for (const w of rows) {
      const t = types.find((x) => x.id === w.typeId)!;
      if (typeFilter.length && !typeFilter.includes(t.key) && !typeFilter.includes(t.id)) continue;
      if (categories.length && !categories.includes(t.category)) continue;
      if (q.parent && w.parentWorkId !== q.parent) continue;
      if (hideCancelled && w.status === LETTER_STATUS.cancelled) continue;
      if (!canSeeWork(w, viewer) && !participant.has(w.id)) continue;
      const closed = isClosed(t, w.status);
      if (q.open === "1" && closed) continue;
      if (q.mine === "1" && w.assigneeUserId !== a.user.id && w.createdBy !== a.user.id) continue;
      if (assignee && w.assigneeUserId !== assignee) continue;
      if (q.due === "overdue" && (closed || !w.dueDate || w.dueDate >= today)) continue;
      if (q.due === "soon" && (closed || !w.dueDate || w.dueDate < today || w.dueDate > soon)) continue;
      if (needle && !foldTr(`${w.number} ${w.title} ${Object.values(w.fields).join(" ")}`).includes(needle)) continue;
      if (q.view && !matchesView(q.view, w, t)) continue;
      found.push({ w, t });
    }
    const ball = await ballCompaniesOf(db, a.project.id, found);
    const out = found.filter((x) => !q.party || (ball.get(x.w.id) ?? []).includes(q.party)).slice(0, limit);
    return { out, ball, today };
  }

  api.get<{ Params: { pid: string }; Querystring: ListQuery }>("/projects/:pid/works", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const { out, ball, today } = await collectWorks(a, req.query);
    const people = [...new Set(out.flatMap((x) => [x.w.createdBy, ...(x.w.assigneeUserId ? [x.w.assigneeUserId] : [])]))];
    const names = await userNames(db, people);
    return out.map(({ w, t }) => ({ ...toSummary(w, t, names, today), ballCompanyIds: ball.get(w.id) ?? [], assigneeName: w.assigneeUserId ? names.get(w.assigneeUserId) : undefined }));
  });

  /** Excel (or CSV) export of the list with the same filters; limited to what the caller may see. */
  api.get<{ Params: { pid: string }; Querystring: ListQuery & { format?: string } }>("/projects/:pid/works/export", async (req, reply) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const t = tFor(requestLanguage(req));
    const { out, ball, today } = await collectWorks(a, req.query, 10000);
    const names = await userNames(db, [...new Set(out.flatMap((x) => [x.w.createdBy, ...(x.w.assigneeUserId ? [x.w.assigneeUserId] : [])]))]);
    const company = await companyNames(db, [...new Set(out.flatMap((x) => [...x.w.toCompanyIds, ...(x.w.fromCompanyId ? [x.w.fromCompanyId] : []), ...(ball.get(x.w.id) ?? [])]))]);
    const cn = (ids: string[]) => ids.map((c) => company.get(c) ?? "").filter(Boolean).join(", ");
    const columns = [
      t("works:export.columns.number"), t("works:export.columns.title"), t("works:export.columns.type"), t("works:export.columns.status"),
      t("works:export.columns.from"), t("works:export.columns.to"), t("works:export.columns.ball"), t("works:export.columns.assignee"),
      t("works:export.columns.dueDate"), t("works:export.columns.created"),
    ];
    const rows = out.map(({ w, t: ty }) => {
      const s = toSummary(w, ty, names, today);
      return [
        w.number,
        w.title,
        s.typeName,
        s.statusLabel,
        cn(w.fromCompanyId ? [w.fromCompanyId] : []),
        cn(w.toCompanyIds),
        cn(ball.get(w.id) ?? []),
        (w.assigneeUserId && names.get(w.assigneeUserId)) || "",
        w.dueDate ?? "",
        w.createdAt.toISOString().slice(0, 10),
      ];
    });
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "works.exported", targetType: "project", targetId: a.project.id, details: { count: rows.length } });
    return sendSheetList(reply, req.query.format === "csv" ? "csv" : "xlsx", `${a.project.code ?? "works"}-${t("works:export.fileName")}`, t("works:export.sheet"), columns, rows);
  });

  /** Bulk edit: the same permission check as a single edit, per record; reports what could not be changed. */
  api.post<{ Params: { pid: string } }>("/projects/:pid/works/bulk", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z
      .object({
        ids: z.array(uuid).min(1).max(200),
        assigneeUserId: uuid.nullable().optional(),
        dueDate: date.nullable().optional(),
      })
      .refine((b) => b.assigneeUserId !== undefined || b.dueDate !== undefined)
      .parse(req.body);
    if (body.assigneeUserId) {
      const [m] = await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, a.project.id), eq(projectMembers.userId, body.assigneeUserId)));
      if (!m) throw badRequest(msg("works:errors.assigneeNotMember"));
    }
    const now = new Date();
    const delegates = body.assigneeUserId !== undefined ? await workAssigneeDelegates(db, a.project.id, body.assigneeUserId, now) : undefined;
    const updated: string[] = [];
    const skipped: string[] = [];
    for (const id of body.ids) {
      let loaded;
      try {
        loaded = await r.visible(a, id);
        requireEdit(loaded.work, a);
      } catch {
        skipped.push(id);
        continue;
      }
      const { work, type } = loaded;
      if (isClosed(type, work.status)) {
        skipped.push(id);
        continue;
      }
      await db.update(works).set({
        ...defined({ assigneeUserId: body.assigneeUserId, dueDate: body.dueDate, assigneeDelegates: delegates }),
        updatedAt: now,
      }).where(eq(works.id, work.id));
      await addEvent(db, work.id, "updated", a.user.id, null, { changed: Object.keys(defined({ assigneeUserId: body.assigneeUserId, dueDate: body.dueDate })), bulk: true });
      await audit(db, { projectId: a.project.id, userId: a.user.id, action: "work.updated", targetType: "work", targetId: work.id, details: { number: work.number, bulk: true, ...defined({ assigneeUserId: body.assigneeUserId, dueDate: body.dueDate }) } });
      if (body.assigneeUserId && body.assigneeUserId !== work.assigneeUserId && body.assigneeUserId !== a.user.id) {
        const n = { projectId: a.project.id, kind: "work.assigned", title: msg("works:notifications.assigned", { number: work.number, title: work.title }), link: workLink(a.project.id, work.id), due: body.dueDate ?? work.dueDate, actorId: a.user.id };
        await notify(db, [body.assigneeUserId], n);
      }
      updated.push(id);
    }
    return { updated, skipped };
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/works", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z.object({
      typeId: uuid.optional(),
      typeKey: z.string().max(40).optional(),
      title: z.string().trim().min(1).max(300),
      fields: fieldsSchema.optional(),
      status: z.string().max(40).optional(),
      fromCompanyId: uuid.nullable().optional(),
      toCompanyIds: z.array(uuid).max(50).optional(),
      ccCompanyIds: z.array(uuid).max(50).optional(),
      assigneeUserId: uuid.nullable().optional(),
      dueDate: date.nullable().optional(),
      replyRequired: z.boolean().optional(),
      links: z.array(linkSchema).max(500).optional(),
      parentWorkId: uuid.nullable().optional(),
      letter: letterPatchSchema.optional(),
      sourceUploadId: z.string().max(4000).optional(),
      /** RFI / submittal: people who advise (co-reviewers) or follow (watchers) the work. */
      coReviewerIds: z.array(uuid).max(50).optional(),
      watcherIds: z.array(uuid).max(50).optional(),
    }).parse(req.body);
    const types = await projectTypes(db, a.project.id);
    const type = types.find((t) => t.id === body.typeId || (!body.typeId && t.key === body.typeKey));
    if (!type) throw notFound(msg("works:entities.workType"));
    requireWorkModule(a, type.category);
    const viewer = viewerOf(a);
    const { letter, sourceUploadId, coReviewerIds, watcherIds, ...rest } = body;
    const peopleData = await peopleDataOf(db, a.project.id, type, coReviewerIds, watcherIds);
    const staged = sourceUploadId ? readUpload(deps.secretKey, sourceUploadId, a.project.id, a.user.id) : null;
    if (staged && (await storage.size(staged.obj.key).catch(() => -1)) !== staged.obj.size)
      throw new HttpError(410, "upload_expired", msg("works:errors.uploadMissing"));
    const work = await createWork(db, a, a.project, type, { userId: a.user.id, companyId: viewer.companyId }, {
      ...rest,
      ...(peopleData ? { data: peopleData } : {}),
      letter: letter ? mergeLetter(emptyLetter(), letter) : null,
      lang: requestLanguage(req),
    });
    if (staged) await attachSourceFile(worksCtx, a.project, work, type, a.user.id, staged.obj, staged.name);
    // A new item changes the status of its package.
    if (work.parentWorkId) await rollupParent(db, work.parentWorkId, a.user.id);
    return r.detail(a, work.id, requestLanguage(req));
  });

  api.get<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const { work } = await r.visible(a, req.params.wid);
    return r.detail(a, work.id, requestLanguage(req));
  });

  api.patch<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const { work, type } = await r.visible(a, req.params.wid);
    requireEdit(work, a);
    const body = z.object({
      title: z.string().trim().min(1).max(300).optional(),
      fields: fieldsSchema.optional(),
      status: z.string().max(40).optional(),
      fromCompanyId: uuid.nullable().optional(),
      toCompanyIds: z.array(uuid).max(50).optional(),
      ccCompanyIds: z.array(uuid).max(50).optional(),
      assigneeUserId: uuid.nullable().optional(),
      dueDate: date.nullable().optional(),
      replyRequired: z.boolean().optional(),
    }).parse(req.body);
    const fields = body.fields ? { ...work.fields, ...body.fields } : undefined;
    if (fields) {
      for (const [k, v] of Object.entries(fields)) if (v === null || v === "") delete fields[k];
      const problems = validateWorkFields(type.fields, fields, false, requestLanguage(req));
      if (problems.length) throw badRequest(problems.join(" "));
    }
    if (body.status !== undefined && body.status !== work.status && isLetterType(type)) {
      const locked: string[] = [LETTER_STATUS.archived, LETTER_STATUS.cancelled];
      if (locked.includes(body.status) || locked.includes(work.status))
        throw conflict(msg("works:errors.useLetterActions"));
    }
    if (body.status !== undefined) {
      if (!type.statuses.some((s) => s.key === body.status))
        throw badRequest(msg("works:errors.invalidStatusFor", { status: body.status, type: localizedWorkType(type, requestLanguage(req)).name, allowed: type.statuses.map((s) => s.key).join(", ") }));
      if (body.status === WORK_STATUS.sent && work.status !== WORK_STATUS.sent)
        throw badRequest(msg("works:errors.useSend"));
    }
    if (work.status !== WORK_STATUS.draft && (body.toCompanyIds || body.ccCompanyIds || body.fromCompanyId !== undefined))
      throw conflict(msg("works:errors.recipientsLocked"));
    const companyIds = [...(body.toCompanyIds ?? []), ...(body.ccCompanyIds ?? []), ...(body.fromCompanyId ? [body.fromCompanyId] : [])];
    await requireProjectCompanies(db, a, companyIds);
    if (body.assigneeUserId) {
      const [m] = await db.select().from(projectMembers)
        .where(and(eq(projectMembers.projectId, a.project.id), eq(projectMembers.userId, body.assigneeUserId)));
      if (!m) throw badRequest(msg("works:errors.assigneeNotMember"));
    }
    const to = body.toCompanyIds ? [...new Set(body.toCompanyIds)] : undefined;
    const cc = body.ccCompanyIds ? [...new Set(body.ccCompanyIds)].filter((c) => !(to ?? work.toCompanyIds).includes(c)) : undefined;
    const now = new Date();
    const closedNow = body.status !== undefined ? isClosed(type, body.status) : undefined;
    // A new assignee: their delegates at this moment (#190); none when the assignee is removed.
    const reassigned = body.assigneeUserId !== undefined && body.assigneeUserId !== work.assigneeUserId;
    const assigneeDelegates = reassigned ? await workAssigneeDelegates(db, a.project.id, body.assigneeUserId ?? null, now) : undefined;
    // "X adına Y": the caller acts on the work as the assignee's delegate.
    const behalf =
      work.assigneeUserId && work.assigneeUserId !== a.user.id && isAssigneeDelegate(work, a.user.id)
        ? { onBehalfOf: { userId: work.assigneeUserId, name: (await userNameMap(db, [work.assigneeUserId])).get(work.assigneeUserId) ?? "?" } }
        : {};
    const [updated] = await db.update(works).set({
      ...defined({
        title: body.title,
        fields,
        status: body.status,
        fromCompanyId: body.fromCompanyId,
        toCompanyIds: to,
        ccCompanyIds: cc,
        assigneeUserId: body.assigneeUserId,
        dueDate: body.dueDate,
        replyRequired: body.replyRequired,
        assigneeDelegates,
      }),
      ...(closedNow === undefined ? {} : { closedAt: closedNow ? (work.closedAt ?? now) : null }),
      updatedAt: now,
    }).where(eq(works.id, work.id)).returning();
    const changed = Object.keys(defined(body)).filter((k) => k !== "status");
    if (changed.length) await addEvent(db, work.id, "updated", a.user.id, null, { changed, ...behalf });
    if (body.status !== undefined && body.status !== work.status) {
      await addEvent(db, work.id, "status", a.user.id, null, { from: work.status, to: body.status, ...behalf });
      if (work.parentWorkId) await rollupParent(db, work.parentWorkId, a.user.id);
    }
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "work.updated",
      targetType: "work",
      targetId: work.id,
      details: { number: work.number, ...defined({ ...body, fields: body.fields ? Object.keys(body.fields) : undefined }), ...behalf },
    });
    if (body.assigneeUserId && body.assigneeUserId !== work.assigneeUserId && body.assigneeUserId !== a.user.id) {
      const n = {
        projectId: a.project.id,
        kind: "work.assigned",
        title: msg("works:notifications.assigned", { number: work.number, title: updated!.title }),
        link: workLink(a.project.id, work.id),
        due: updated!.dueDate,
        actorId: a.user.id,
      };
      await notify(db, [body.assigneeUserId], n);
      await notifyDelegates(db, assigneeDelegates ?? [], n);
    }
    return r.detail(a, updated!.id, requestLanguage(req));
  });

  api.post<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/comments", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const { work } = await r.visible(a, req.params.wid);
    const body = z.object({ body: z.string().trim().min(1).max(10000) }).parse(req.body);
    // A co-reviewer's comment is marked as advice to the answering side.
    const advice = workPeople(work.data).coReviewerIds.includes(a.user.id);
    await addEvent(db, work.id, "comment", a.user.id, body.body, advice ? { role: "coReviewer" } : undefined);
    await db.update(works).set({ updatedAt: new Date() }).where(eq(works.id, work.id));
    return r.detail(a, work.id, requestLanguage(req));
  });
}
