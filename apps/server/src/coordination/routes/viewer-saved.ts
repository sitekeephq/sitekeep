/**
 * Saved viewer views and selection sets of the 3D viewer (#207, packages/shared viewer-saved.ts).
 *
 * Both are project records with one sharing model: `private` (owner only), `project` (every
 * member) or `restricted` (owner, project admins and members of the chosen project roles or
 * firms). A saved view is also hidden from anyone who cannot open every model version it shows
 * (folder permissions, as for model markups), so a `?view=` link never reveals a model.
 * Only the owner and project admins rename, re-share or delete. Every change is audited.
 * Hidden records answer 404, like the rest of the API.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  can,
  VIEWER_SAVED_LIMITS,
  VIEWER_SHARE_VISIBILITIES,
  type ViewerSavedViewDto,
  type ViewerSelectionSetDto,
  type ViewerShare,
  type ViewerShareVisibility,
} from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { FolderTree, isUuid, projectAccess, userNames, type ProjectAccess } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest, forbidden, notFound } from "../../core/platform/http.js";
import type { Db } from "../../db/index.js";
import { fileVersions, files, projectCompanies, projectRoles, viewerSavedViews, viewerSelectionSets } from "../../db/schema.js";
import { msg } from "../../i18n/index.js";
import { viewpointSchema } from "./issues.js";

type ViewRow = typeof viewerSavedViews.$inferSelect;
type SetRow = typeof viewerSelectionSets.$inferSelect;
type Shared = { ownerId: string; visibility: ViewerShareVisibility; roleIds: string[]; companyIds: string[] };
type User = NonNullable<FastifyRequest["user"]>;

const nameSchema = z.string().trim().min(1).max(VIEWER_SAVED_LIMITS.name);
const idList = z.array(z.string().uuid()).max(VIEWER_SAVED_LIMITS.shareTargets);
const shareFields = {
  visibility: z.enum(VIEWER_SHARE_VISIBILITIES as [ViewerShareVisibility, ...ViewerShareVisibility[]]).optional(),
  roleIds: idList.optional(),
  companyIds: idList.optional(),
};
const viewCreate = z.object({ name: nameSchema, viewpoint: viewpointSchema, ...shareFields });
const setCreate = z.object({
  name: nameSchema,
  guids: z.array(z.string().trim().min(1).max(64)).min(1).max(VIEWER_SAVED_LIMITS.guids),
  versionIds: z.array(z.string().uuid()).max(100).optional(),
  ...shareFields,
});
const update = z.object({ name: nameSchema.optional(), ...shareFields });

const viewEntity = msg("coordination:entities.savedView");
const setEntity = msg("coordination:entities.selectionSet");

/** The sharing rule (also used by the tests through the routes). */
export function sharedWith(a: ProjectAccess, row: Shared): boolean {
  if (row.ownerId === a.user.id) return true;
  if (row.visibility === "project") return true;
  if (row.visibility === "restricted") {
    if (a.isProjectAdmin) return true;
    const { roleIds, companyId } = a.principal;
    return row.roleIds.some((r) => !!roleIds?.includes(r)) || (!!companyId && row.companyIds.includes(companyId));
  }
  return false;
}

function canEdit(a: ProjectAccess, row: Shared): boolean {
  return row.ownerId === a.user.id || a.isProjectAdmin;
}

/** Visibility, roles and firms checked against the project; a missing visibility keeps `current`. */
async function resolveShare(db: Db, a: ProjectAccess, body: Partial<ViewerShare>, current?: ViewerShare): Promise<ViewerShare> {
  const visibility = body.visibility ?? current?.visibility ?? "private";
  if (visibility !== "restricted") return { visibility, roleIds: [], companyIds: [] };
  const roleIds = [...new Set(body.roleIds ?? current?.roleIds ?? [])];
  const companyIds = [...new Set(body.companyIds ?? current?.companyIds ?? [])];
  if (!roleIds.length && !companyIds.length) throw badRequest(msg("coordination:viewerSaved.restrictedNeedsTarget"));
  if (roleIds.length) {
    const found = await db
      .select({ id: projectRoles.id })
      .from(projectRoles)
      .where(and(eq(projectRoles.projectId, a.project.id), inArray(projectRoles.id, roleIds)));
    if (found.length !== roleIds.length) throw badRequest(msg("coordination:viewerSaved.roleNotInProject"));
  }
  if (companyIds.length) {
    const found = await db
      .select({ id: projectCompanies.companyId })
      .from(projectCompanies)
      .where(and(eq(projectCompanies.projectId, a.project.id), inArray(projectCompanies.companyId, companyIds)));
    if (found.length !== companyIds.length) throw badRequest(msg("coordination:viewerSaved.companyNotInProject"));
  }
  return { visibility, roleIds, companyIds };
}

/** Model versions of the project the caller can open (folder permissions, like model markups). */
async function visibleVersions(db: Db, a: ProjectAccess, ids: string[]): Promise<Set<string>> {
  const list = [...new Set(ids.filter(isUuid))];
  if (!list.length) return new Set();
  const rows = await db
    .select({ versionId: fileVersions.id, folderId: files.folderId, createdBy: files.createdBy, securityClass: files.securityClass })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(and(inArray(fileVersions.id, list), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
  const tree = await FolderTree.load(db, a.project.id);
  return new Set(
    rows
      .filter((r) => {
        if (!tree.byId.has(r.folderId) || tree.fileRestricted(a.principal, r, "hideFromOthers")) return false;
        const p = tree.permission(a.principal, r.folderId);
        return can(p.level, "view") || (p.canUpload && r.createdBy === a.user.id);
      })
      .map((r) => r.versionId),
  );
}

function base(a: ProjectAccess, r: ViewRow | SetRow, names: Map<string, string>) {
  return {
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    versionIds: r.versionIds,
    visibility: r.visibility,
    roleIds: r.roleIds,
    companyIds: r.companyIds,
    ownerId: r.ownerId,
    ownerName: names.get(r.ownerId),
    canEdit: canEdit(a, r),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

async function viewDtos(db: Db, a: ProjectAccess, rows: ViewRow[], withSnapshot: boolean): Promise<ViewerSavedViewDto[]> {
  const names = await userNames(db, rows.map((r) => r.ownerId));
  return rows.map((r) => ({ ...base(a, r, names), viewpoint: withSnapshot ? r.viewpoint : { ...r.viewpoint, snapshot: undefined } }));
}

async function setDtos(db: Db, a: ProjectAccess, rows: SetRow[]): Promise<ViewerSelectionSetDto[]> {
  const names = await userNames(db, rows.map((r) => r.ownerId));
  return rows.map((r) => ({ ...base(a, r, names), guids: r.guids }));
}

async function visibleViews(db: Db, a: ProjectAccess, rows: ViewRow[]): Promise<ViewRow[]> {
  const shared = rows.filter((r) => sharedWith(a, r));
  const open = await visibleVersions(db, a, shared.flatMap((r) => r.versionIds));
  return shared.filter((r) => r.versionIds.every((v) => open.has(v)));
}

async function loadView(db: Db, pid: string, id: string, user: User) {
  const a = await projectAccess(db, pid, user);
  if (!isUuid(id)) throw notFound(viewEntity);
  const [row] = await db.select().from(viewerSavedViews).where(and(eq(viewerSavedViews.id, id), eq(viewerSavedViews.projectId, a.project.id)));
  if (!row || !(await visibleViews(db, a, [row])).length) throw notFound(viewEntity);
  return { a, row };
}

async function loadSet(db: Db, pid: string, id: string, user: User) {
  const a = await projectAccess(db, pid, user);
  if (!isUuid(id)) throw notFound(setEntity);
  const [row] = await db
    .select()
    .from(viewerSelectionSets)
    .where(and(eq(viewerSelectionSets.id, id), eq(viewerSelectionSets.projectId, a.project.id)));
  if (!row || !sharedWith(a, row)) throw notFound(setEntity);
  return { a, row };
}

function shareDetails(s: ViewerShare) {
  return { visibility: s.visibility, roles: s.roleIds.length, firms: s.companyIds.length };
}

export async function viewerSavedRoutes(api: FastifyInstance, { db }: AppDeps) {
  // ------------------------------------------------------------------ saved views

  api.get<{ Params: { pid: string } }>("/projects/:pid/viewer-views", async (req): Promise<ViewerSavedViewDto[]> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const rows = await db.select().from(viewerSavedViews).where(eq(viewerSavedViews.projectId, a.project.id)).orderBy(asc(viewerSavedViews.createdAt));
    return viewDtos(db, a, await visibleViews(db, a, rows), false);
  });

  api.get<{ Params: { pid: string; id: string } }>("/projects/:pid/viewer-views/:id", async (req): Promise<ViewerSavedViewDto> => {
    const { a, row } = await loadView(db, req.params.pid, req.params.id, req.user!);
    return (await viewDtos(db, a, [row], true))[0]!;
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/viewer-views", async (req): Promise<ViewerSavedViewDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = viewCreate.parse(req.body);
    const versionIds = [...new Set(body.viewpoint.fileVersionIds)];
    const open = await visibleVersions(db, a, versionIds);
    if (versionIds.some((v) => !open.has(v))) throw notFound(msg("coordination:entities.file"));
    const share = await resolveShare(db, a, body);
    const [row] = await db
      .insert(viewerSavedViews)
      .values({ projectId: a.project.id, name: body.name, viewpoint: body.viewpoint, versionIds, ...share, ownerId: a.user.id })
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_view.created",
      targetType: "viewer_view",
      targetId: row!.id,
      details: { name: row!.name, models: versionIds.length, ...shareDetails(share) },
    });
    return (await viewDtos(db, a, [row!], false))[0]!;
  });

  api.patch<{ Params: { pid: string; id: string } }>("/projects/:pid/viewer-views/:id", async (req): Promise<ViewerSavedViewDto> => {
    const { a, row } = await loadView(db, req.params.pid, req.params.id, req.user!);
    if (!canEdit(a, row)) throw forbidden(msg("coordination:viewerSaved.editRole"));
    const body = update.parse(req.body);
    const share = await resolveShare(db, a, body, row);
    const [next] = await db
      .update(viewerSavedViews)
      .set({ name: body.name ?? row.name, ...share, updatedAt: new Date() })
      .where(eq(viewerSavedViews.id, row.id))
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_view.updated",
      targetType: "viewer_view",
      targetId: row.id,
      details: { name: next!.name, ...shareDetails(share) },
    });
    return (await viewDtos(db, a, [next!], false))[0]!;
  });

  api.delete<{ Params: { pid: string; id: string } }>("/projects/:pid/viewer-views/:id", async (req) => {
    const { a, row } = await loadView(db, req.params.pid, req.params.id, req.user!);
    if (!canEdit(a, row)) throw forbidden(msg("coordination:viewerSaved.editRole"));
    await db.delete(viewerSavedViews).where(eq(viewerSavedViews.id, row.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_view.deleted",
      targetType: "viewer_view",
      targetId: row.id,
      details: { name: row.name },
    });
    return { ok: true };
  });

  // ------------------------------------------------------------------ selection sets

  api.get<{ Params: { pid: string } }>("/projects/:pid/viewer-selection-sets", async (req): Promise<ViewerSelectionSetDto[]> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const rows = await db
      .select()
      .from(viewerSelectionSets)
      .where(eq(viewerSelectionSets.projectId, a.project.id))
      .orderBy(asc(viewerSelectionSets.createdAt));
    return setDtos(db, a, rows.filter((r) => sharedWith(a, r)));
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/viewer-selection-sets", async (req): Promise<ViewerSelectionSetDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = setCreate.parse(req.body);
    // Only versions the caller can open are kept (they are information, not a permission).
    const open = await visibleVersions(db, a, body.versionIds ?? []);
    const share = await resolveShare(db, a, body);
    const [row] = await db
      .insert(viewerSelectionSets)
      .values({
        projectId: a.project.id,
        name: body.name,
        guids: [...new Set(body.guids)],
        versionIds: [...open],
        ...share,
        ownerId: a.user.id,
      })
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_selection_set.created",
      targetType: "viewer_selection_set",
      targetId: row!.id,
      details: { name: row!.name, elements: row!.guids.length, ...shareDetails(share) },
    });
    return (await setDtos(db, a, [row!]))[0]!;
  });

  api.patch<{ Params: { pid: string; id: string } }>("/projects/:pid/viewer-selection-sets/:id", async (req): Promise<ViewerSelectionSetDto> => {
    const { a, row } = await loadSet(db, req.params.pid, req.params.id, req.user!);
    if (!canEdit(a, row)) throw forbidden(msg("coordination:viewerSaved.editRole"));
    const body = update.parse(req.body);
    const share = await resolveShare(db, a, body, row);
    const [next] = await db
      .update(viewerSelectionSets)
      .set({ name: body.name ?? row.name, ...share, updatedAt: new Date() })
      .where(eq(viewerSelectionSets.id, row.id))
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_selection_set.updated",
      targetType: "viewer_selection_set",
      targetId: row.id,
      details: { name: next!.name, ...shareDetails(share) },
    });
    return (await setDtos(db, a, [next!]))[0]!;
  });

  api.delete<{ Params: { pid: string; id: string } }>("/projects/:pid/viewer-selection-sets/:id", async (req) => {
    const { a, row } = await loadSet(db, req.params.pid, req.params.id, req.user!);
    if (!canEdit(a, row)) throw forbidden(msg("coordination:viewerSaved.editRole"));
    await db.delete(viewerSelectionSets).where(eq(viewerSelectionSets.id, row.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "viewer_selection_set.deleted",
      targetType: "viewer_selection_set",
      targetId: row.id,
      details: { name: row.name },
    });
    return { ok: true };
  });
}
