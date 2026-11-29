/**
 * Assets register (#207 P3, docs/features/ASSETS.md): list, read, create, change, delete and CSV export of a
 * project's assets. Every member reads; members create; the creator and project administrators change and
 * delete. Locations and documents must belong to the project, documents must be visible to the caller, and a
 * reader only sees the documents they may open. Every change is audited. Ids are always scoped by project.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ASSET_LIMITS, ASSET_STATUSES, can, type AssetDto, type AssetStatus } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { FolderTree, isUuid, projectAccess, userNames, type ProjectAccess } from "../core/security/access.js";
import { audit } from "../core/platform/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import type { Db } from "../db/index.js";
import { assets, files, locations } from "../db/schema.js";
import { msg, tReq } from "../i18n/index.js";
import { toCsv } from "../docintel/export.js";

type Row = typeof assets.$inferSelect;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();
const fields = {
  category: text(ASSET_LIMITS.category),
  status: z.enum(ASSET_STATUSES as unknown as [AssetStatus, ...AssetStatus[]]).optional(),
  locationId: z.string().uuid().nullable().optional(),
  modelGuid: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z_$]{22}$/)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  manufacturer: text(ASSET_LIMITS.text),
  modelNo: text(ASSET_LIMITS.text),
  serialNo: text(ASSET_LIMITS.text),
  installedOn: day,
  warrantyUntil: day,
  notes: text(ASSET_LIMITS.notes),
  documentFileIds: z.array(z.string().uuid()).max(ASSET_LIMITS.documents).optional(),
};
const createSchema = z.object({ code: z.string().trim().min(1).max(ASSET_LIMITS.code), name: z.string().trim().min(1).max(ASSET_LIMITS.name), ...fields }).strict();
const updateSchema = z.object({ code: z.string().trim().min(1).max(ASSET_LIMITS.code).optional(), name: z.string().trim().min(1).max(ASSET_LIMITS.name).optional(), ...fields }).strict();

const entity = () => msg("assets:entities.asset");

function canEdit(a: ProjectAccess, r: Row): boolean {
  return a.isProjectAdmin || r.createdBy === a.user.id;
}

/** Files of the project the caller can see, by id. */
async function visibleFiles(db: Db, a: ProjectAccess, ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(isUuid))];
  if (!list.length) return new Map();
  const rows = await db
    .select({ id: files.id, name: files.name, folderId: files.folderId, securityClass: files.securityClass })
    .from(files)
    .where(and(inArray(files.id, list), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
  const tree = await FolderTree.load(db, a.project.id);
  return new Map(rows.filter((r) => tree.byId.has(r.folderId) && can(tree.permission(a.principal, r.folderId).level, "view") && !tree.fileRestricted(a.principal, r, "hideFromOthers")).map((r) => [r.id, r.name]));
}

async function checkLocation(db: Db, a: ProjectAccess, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const [row] = await db.select({ id: locations.id }).from(locations).where(and(eq(locations.id, id), eq(locations.projectId, a.project.id)));
  if (!row) throw notFound(msg("assets:entities.location"));
}

async function checkDocuments(db: Db, a: ProjectAccess, ids: string[] | undefined): Promise<string[] | undefined> {
  if (!ids) return undefined;
  const unique = [...new Set(ids)];
  const seen = await visibleFiles(db, a, unique);
  if (unique.some((id) => !seen.has(id))) throw notFound(msg("assets:entities.document"));
  return unique;
}

async function toDtos(db: Db, a: ProjectAccess, rows: Row[]): Promise<AssetDto[]> {
  const locIds = [...new Set(rows.map((r) => r.locationId).filter((x): x is string => !!x))];
  const locs = locIds.length ? await db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, locIds)) : [];
  const locName = new Map(locs.map((l) => [l.id, l.name]));
  const docs = await visibleFiles(db, a, rows.flatMap((r) => r.documentFileIds));
  const names = await userNames(db, rows.map((r) => r.createdBy));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    code: r.code,
    name: r.name,
    category: r.category,
    status: r.status,
    locationId: r.locationId,
    locationName: r.locationId ? (locName.get(r.locationId) ?? null) : null,
    modelGuid: r.modelGuid,
    manufacturer: r.manufacturer,
    modelNo: r.modelNo,
    serialNo: r.serialNo,
    installedOn: r.installedOn,
    warrantyUntil: r.warrantyUntil,
    notes: r.notes,
    documents: r.documentFileIds.filter((id) => docs.has(id)).map((id) => ({ fileId: id, name: docs.get(id)! })),
    createdBy: r.createdBy,
    createdByName: names.get(r.createdBy),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    canEdit: canEdit(a, r),
  }));
}

async function load(db: Db, a: ProjectAccess, id: string): Promise<Row> {
  if (!isUuid(id)) throw notFound(entity());
  const [row] = await db.select().from(assets).where(and(eq(assets.id, id), eq(assets.projectId, a.project.id)));
  if (!row) throw notFound(entity());
  return row;
}

async function codeFree(db: Db, projectId: string, code: string, self?: string): Promise<void> {
  const [other] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.projectId, projectId), eq(assets.code, code)));
  if (other && other.id !== self) throw conflict(msg("assets:errors.codeInUse", { code }));
}

function readOnly(a: ProjectAccess): void {
  if (a.user.token?.scope === "read") throw forbidden(msg("errors:forbidden"));
}

export async function assetRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.get<{ Params: { pid: string } }>("/projects/:pid/assets", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const rows = await db.select().from(assets).where(eq(assets.projectId, a.project.id)).orderBy(asc(assets.code));
    return toDtos(db, a, rows);
  });

  api.get<{ Params: { pid: string; id: string } }>("/projects/:pid/assets/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    return (await toDtos(db, a, [await load(db, a, req.params.id)]))[0];
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/assets", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    readOnly(a);
    const body = createSchema.parse(req.body);
    if (body.installedOn && body.warrantyUntil && body.warrantyUntil < body.installedOn) throw badRequest(msg("assets:errors.warrantyBeforeInstall"));
    await codeFree(db, a.project.id, body.code);
    await checkLocation(db, a, body.locationId);
    const documentFileIds = (await checkDocuments(db, a, body.documentFileIds)) ?? [];
    const [row] = await db
      .insert(assets)
      .values({
        projectId: a.project.id,
        code: body.code,
        name: body.name,
        category: body.category ?? null,
        status: body.status ?? "planned",
        locationId: body.locationId ?? null,
        modelGuid: body.modelGuid ?? null,
        manufacturer: body.manufacturer ?? null,
        modelNo: body.modelNo ?? null,
        serialNo: body.serialNo ?? null,
        installedOn: body.installedOn ?? null,
        warrantyUntil: body.warrantyUntil ?? null,
        notes: body.notes ?? null,
        documentFileIds,
        createdBy: a.user.id,
      })
      .returning();
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "asset.created", targetType: "asset", targetId: row!.id, details: { code: row!.code } });
    return (await toDtos(db, a, [row!]))[0];
  });

  api.patch<{ Params: { pid: string; id: string } }>("/projects/:pid/assets/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    readOnly(a);
    const row = await load(db, a, req.params.id);
    if (!canEdit(a, row)) throw forbidden(msg("assets:errors.editRole"));
    const body = updateSchema.parse(req.body);
    if (body.code) await codeFree(db, a.project.id, body.code, row.id);
    await checkLocation(db, a, body.locationId);
    // Documents the caller cannot see stay linked when they edit the list (they cannot unlink what they do not see).
    let documentFileIds = row.documentFileIds;
    if (body.documentFileIds) {
      const hidden = row.documentFileIds.filter((id) => !(body.documentFileIds ?? []).includes(id));
      const seenHidden = await visibleFiles(db, a, hidden);
      documentFileIds = [...(await checkDocuments(db, a, body.documentFileIds))!, ...hidden.filter((id) => !seenHidden.has(id))];
    }
    const installedOn = body.installedOn === undefined ? row.installedOn : body.installedOn;
    const warrantyUntil = body.warrantyUntil === undefined ? row.warrantyUntil : body.warrantyUntil;
    if (installedOn && warrantyUntil && warrantyUntil < installedOn) throw badRequest(msg("assets:errors.warrantyBeforeInstall"));
    const { documentFileIds: _d, ...rest } = body;
    const set: Partial<typeof assets.$inferInsert> = { documentFileIds, updatedAt: new Date() };
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (set as Record<string, unknown>)[k] = v;
    const [next] = await db.update(assets).set(set).where(eq(assets.id, row.id)).returning();
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "asset.updated",
      targetType: "asset",
      targetId: row.id,
      details: { code: next!.code, fields: Object.keys(body).sort() },
    });
    return (await toDtos(db, a, [next!]))[0];
  });

  api.delete<{ Params: { pid: string; id: string } }>("/projects/:pid/assets/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    readOnly(a);
    const row = await load(db, a, req.params.id);
    if (!canEdit(a, row)) throw forbidden(msg("assets:errors.editRole"));
    await db.delete(assets).where(eq(assets.id, row.id));
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "asset.deleted", targetType: "asset", targetId: row.id, details: { code: row.code, name: row.name } });
    return { ok: true };
  });

  /** CSV (semicolon, UTF-8 with BOM) of the register, in the caller's language. */
  api.get<{ Params: { pid: string } }>("/projects/:pid/assets.csv", async (req, reply) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const rows = await toDtos(db, a, await db.select().from(assets).where(eq(assets.projectId, a.project.id)).orderBy(asc(assets.code)));
    const tr = tReq(req);
    const t = (k: string) => tr(`assets:csv.${k}` as never);
    const header = ["code", "name", "category", "status", "location", "modelGuid", "manufacturer", "modelNo", "serialNo", "installedOn", "warrantyUntil", "documents", "notes"].map(t);
    const csv = toCsv(
      header,
      rows.map((r) => [r.code, r.name, r.category ?? "", tr(`assets:status.${r.status}` as never), r.locationName ?? "", r.modelGuid ?? "", r.manufacturer ?? "", r.modelNo ?? "", r.serialNo ?? "", r.installedOn ?? "", r.warrantyUntil ?? "", r.documents.map((d) => d.name).join(", "), r.notes ?? ""]),
    );
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "asset.exported", details: { rows: rows.length } });
    const file = `${a.project.code}-assets-${new Date().toISOString().slice(0, 10)}.csv`.replace(/[^\w.-]/g, "_");
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${file}"`).send(csv);
  });
}
