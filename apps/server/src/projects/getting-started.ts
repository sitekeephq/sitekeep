import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { GettingStartedDto } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { projectAccess } from "../core/security/access.js";
import { files, folders, namingStandards, projectMembers } from "../db/schema.js";
import { reviews } from "../db/schema-workflow.js";

/**
 * "Başlangıç" list of a new project (#207 §2): five first steps and whether each is done. Counts only,
 * no names: any member may ask; the page shows it to project administrators.
 */
export async function gettingStarted(db: Db, projectId: string, rootFolderId: string | null): Promise<GettingStartedDto> {
  const one = async (q: Promise<unknown[]>) => (await q).length > 0;
  const [members, folderStructure, naming, upload, review] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId))
      .then((r) => (r[0]?.n ?? 0) > 1),
    // A folder below the top-level ones (the ISO 19650 state folders every project starts with).
    one(
      db
        .select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.projectId, projectId), isNull(folders.deletedAt), isNotNull(folders.parentId), rootFolderId ? ne(folders.parentId, rootFolderId) : sql`true`))
        .limit(1),
    ),
    one(db.select({ id: namingStandards.id }).from(namingStandards).where(eq(namingStandards.projectId, projectId)).limit(1)),
    one(db.select({ id: files.id }).from(files).where(and(eq(files.projectId, projectId), isNull(files.deletedAt))).limit(1)),
    one(db.select({ id: reviews.id }).from(reviews).where(eq(reviews.projectId, projectId)).limit(1)),
  ]);
  return { members, folderStructure, naming, upload, review };
}

export function gettingStartedRoutes(api: FastifyInstance, db: Db) {
  api.get<{ Params: { pid: string } }>("/projects/:pid/getting-started", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    return gettingStarted(db, a.project.id, a.project.rootFolderId);
  });
}
