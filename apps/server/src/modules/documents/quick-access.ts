/**
 * Quick access in Documents (#207 P2): the caller's favourite files, the files they opened lately
 * and the files shared with them (sent works addressed to their company or assigned to them).
 * Every list is filtered by the caller's folder permissions: a file they can no longer see drops out.
 */
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { QuickFileDto, QuickFileList } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { FolderTree, isUuid, projectAccess, type ProjectAccess } from "../../core/security/access.js";
import type { Db } from "../../db/index.js";
import { auditLog, fileFavourites, fileVersions, files, workLinks, works } from "../../db/schema.js";
import { notFound } from "../../core/platform/http.js";
import { msg } from "../../i18n/index.js";
import { folderDisplayPath } from "./path.js";
import { requireView } from "./files.js";

/** Items per list. */
export const QUICK_LIMIT = 30;
const FAVOURITES_MAX = 500;

type FileRow = typeof files.$inferSelect;

export async function quickAccessRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.get<{ Params: { pid: string; list: string } }>("/projects/:pid/quick-files/:list", async (req) => {
    const list = req.params.list as QuickFileList;
    if (list !== "favourites" && list !== "recent" && list !== "shared") throw notFound(msg("documents:entities.file"));
    const a = await projectAccess(db, req.params.pid, req.user!);
    const tree = await FolderTree.load(db, a.project.id);
    const favs = await favouriteIds(db, a);
    let picked: { fileId: string; at: Date; via?: string }[];
    if (list === "favourites") {
      picked = (
        await db
          .select({ fileId: fileFavourites.fileId, at: fileFavourites.createdAt })
          .from(fileFavourites)
          .where(and(eq(fileFavourites.projectId, a.project.id), eq(fileFavourites.userId, a.user.id)))
          .orderBy(desc(fileFavourites.createdAt))
          .limit(FAVOURITES_MAX)
      ).map((r) => ({ fileId: r.fileId, at: r.at }));
    } else if (list === "recent") {
      // Viewed or downloaded by the caller, newest first (the audit log, so it follows them across devices).
      const rows = await db
        .select({ fileId: auditLog.targetId, at: sql<Date>`max(${auditLog.at})`.as("last_at") })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.projectId, a.project.id),
            eq(auditLog.userId, a.user.id),
            eq(auditLog.targetType, "file"),
            inArray(auditLog.action, ["file.viewed", "file.downloaded"]),
            isNotNull(auditLog.targetId),
          ),
        )
        .groupBy(auditLog.targetId)
        .orderBy(sql`last_at desc`)
        .limit(QUICK_LIMIT * 3);
      picked = rows.filter((r) => r.fileId && isUuid(r.fileId)).map((r) => ({ fileId: r.fileId!, at: new Date(r.at) }));
    } else {
      picked = await sharedWithMe(db, a);
    }
    const ids = [...new Set(picked.map((p) => p.fileId))];
    if (!ids.length) return [];
    const rows = await db
      .select({ f: files, v: fileVersions })
      .from(files)
      .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
      .where(and(inArray(files.id, ids), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
    const byId = new Map(rows.map((r) => [r.f.id, r]));
    const out: QuickFileDto[] = [];
    const seen = new Set<string>();
    for (const p of picked) {
      const r = byId.get(p.fileId);
      if (!r || seen.has(p.fileId) || !canSee(tree, a, r.f)) continue;
      seen.add(p.fileId);
      out.push({
        id: r.f.id,
        name: r.f.name,
        folderId: r.f.folderId,
        folderPath: folderDisplayPath(tree, r.f.folderId),
        version: r.f.currentVersion,
        versionId: r.v.id,
        at: p.at.toISOString(),
        favourite: favs.has(r.f.id),
        ...(p.via ? { via: p.via } : {}),
      });
      if (list !== "favourites" && out.length >= QUICK_LIMIT) break;
    }
    return out;
  });

  /** The caller's favourite file ids in the project (the star in lists and the drawer). */
  api.get<{ Params: { pid: string } }>("/projects/:pid/favourites", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    return [...(await favouriteIds(db, a))];
  });

  api.put<{ Params: { pid: string; fid: string } }>("/projects/:pid/files/:fid/favourite", async (req) => {
    const { a, file } = await visibleFile(db, req.params.pid, req.params.fid, req.user!);
    const [{ count }] = (await db
      .select({ count: sql<number>`count(*)::int` })
      .from(fileFavourites)
      .where(and(eq(fileFavourites.projectId, a.project.id), eq(fileFavourites.userId, a.user.id)))) as [{ count: number }];
    if (count >= FAVOURITES_MAX) return { favourite: false, limit: FAVOURITES_MAX };
    await db.insert(fileFavourites).values({ userId: a.user.id, fileId: file.id, projectId: a.project.id }).onConflictDoNothing();
    return { favourite: true };
  });

  api.delete<{ Params: { pid: string; fid: string } }>("/projects/:pid/files/:fid/favourite", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    if (!isUuid(req.params.fid)) throw notFound(msg("documents:entities.file"));
    await db
      .delete(fileFavourites)
      .where(and(eq(fileFavourites.userId, a.user.id), eq(fileFavourites.fileId, req.params.fid), eq(fileFavourites.projectId, a.project.id)));
    return { favourite: false };
  });
}

async function favouriteIds(db: Db, a: ProjectAccess): Promise<Set<string>> {
  const rows = await db
    .select({ fileId: fileFavourites.fileId })
    .from(fileFavourites)
    .where(and(eq(fileFavourites.projectId, a.project.id), eq(fileFavourites.userId, a.user.id)));
  return new Set(rows.map((r) => r.fileId));
}

function canSee(tree: FolderTree, a: ProjectAccess, f: FileRow): boolean {
  if (!tree.byId.has(f.folderId)) return false;
  try {
    requireView(tree, a, f);
    return true;
  } catch {
    return false;
  }
}

async function visibleFile(db: Db, pid: string, fid: string, user: NonNullable<Parameters<typeof projectAccess>[2]>) {
  const a = await projectAccess(db, pid, user);
  if (!isUuid(fid)) throw notFound(msg("documents:entities.file"));
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fid), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
  const tree = await FolderTree.load(db, a.project.id);
  if (!file || !canSee(tree, a, file)) throw notFound(msg("documents:entities.file"));
  return { a, file, tree };
}

/**
 * Files of sent works (transmittals, letters, RFIs …) addressed to the caller's company (Gereği or
 * Bilgi) or assigned to the caller, newest send first. `via` is the work number.
 */
async function sharedWithMe(db: Db, a: ProjectAccess): Promise<{ fileId: string; at: Date; via: string }[]> {
  const company = a.principal.companyId;
  const addressed = or(
    eq(works.assigneeUserId, a.user.id),
    ...(company ? [sql`${company}::uuid = any(${works.toCompanyIds})`, sql`${company}::uuid = any(${works.ccCompanyIds})`] : []),
  );
  const rows = await db
    .select({ fileId: fileVersions.fileId, at: works.sentAt, number: works.number })
    .from(works)
    .innerJoin(workLinks, and(eq(workLinks.workId, works.id), eq(workLinks.kind, "file_version")))
    .innerJoin(fileVersions, eq(fileVersions.id, workLinks.targetId))
    .where(and(eq(works.projectId, a.project.id), isNotNull(works.sentAt), sql`${works.createdBy} <> ${a.user.id}`, addressed))
    .orderBy(desc(works.sentAt))
    .limit(QUICK_LIMIT * 3);
  return rows.map((r) => ({ fileId: r.fileId, at: r.at!, via: r.number }));
}
