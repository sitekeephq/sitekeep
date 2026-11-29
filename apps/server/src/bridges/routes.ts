/**
 * Bridges between projects (#207 P3, docs/features/PROJECT_BRIDGES.md): share a folder (with its subfolders) or
 * an issue of project A read-only into project B.
 *
 * Security:
 * - Off by default: a system administrator turns it on (Gizlilik Merkezi → Dış Bağlantılar, "project_bridges");
 *   off, every bridge address answers 404 and nothing is shared.
 * - Making one needs project administrator rights in both projects (system administrators may); the folder or
 *   issue must belong to the source project. Either side's administrators revoke it.
 * - Members of the target project read through the bridge only: the shared folder's subtree (current versions,
 *   no deleted files) or the one issue. Ids are always checked against the bridge (no IDOR): a file outside the
 *   shared folder, another project's ids or a revoked bridge answer 404. A bridge whose maker is no longer an
 *   administrator of the source project stops sharing.
 * - Audit: made, revoked (both projects) and every download (`file.downloaded` with `via: "bridge"`, in both).
 */
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { BRIDGE_KINDS, type BridgeDto, type BridgeFileDto, type BridgeIssueDto } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { FolderTree, isUuid, projectAccess, userNames, type ProjectAccess } from "../core/security/access.js";
import { audit } from "../core/platform/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import type { Db } from "../db/index.js";
import { fileVersions, files, issueComments, issues, projectBridges, projectMembers, projects, users } from "../db/schema.js";
import { getSetting, putSetting } from "../ai/settings.js";
import { msg } from "../i18n/index.js";
import { folderDisplayPath } from "../modules/documents/path.js";

export const BRIDGES_SETTING = "projects.bridges";
type Bridge = typeof projectBridges.$inferSelect;
type User = NonNullable<FastifyRequest["user"]>;

export async function bridgesEnabled(db: Db): Promise<boolean> {
  return (await getSetting<{ enabled?: boolean }>(db, BRIDGES_SETTING, {})).enabled === true;
}

export async function setBridgesEnabled(db: Db, enabled: boolean, userId: string): Promise<void> {
  await putSetting(db, BRIDGES_SETTING, { enabled }, userId);
}

const entity = () => msg("bridges:entities.bridge");

async function isAdminOf(db: Db, user: User, projectId: string): Promise<boolean> {
  if (user.isAdmin) return true;
  const [m] = await db
    .select({ admin: projectMembers.isProjectAdmin })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)));
  return !!m?.admin;
}

/** The maker still administers the source project (else the bridge shares nothing). */
async function makerStillAdmin(db: Db, b: Bridge): Promise<boolean> {
  const [m] = await db
    .select({ admin: projectMembers.isProjectAdmin })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, b.sourceProjectId), eq(projectMembers.userId, b.createdBy)));
  if (m?.admin) return true;
  const [u] = await db.select({ isAdmin: users.isAdmin, disabled: users.disabled }).from(users).where(eq(users.id, b.createdBy));
  return !!u?.isAdmin && !u.disabled;
}

async function toDtos(db: Db, rows: Bridge[]): Promise<BridgeDto[]> {
  if (!rows.length) return [];
  const pids = [...new Set(rows.flatMap((r) => [r.sourceProjectId, r.targetProjectId]))];
  const ps = new Map((await db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(inArray(projects.id, pids))).map((p) => [p.id, p]));
  const names = await userNames(db, rows.map((r) => r.createdBy));
  const out: BridgeDto[] = [];
  const trees = new Map<string, FolderTree>();
  for (const r of rows) {
    let label = "";
    if (r.kind === "folder") {
      const tree = trees.get(r.sourceProjectId) ?? (await FolderTree.load(db, r.sourceProjectId));
      trees.set(r.sourceProjectId, tree);
      label = tree.byId.has(r.sourceId) ? folderDisplayPath(tree, r.sourceId) : "—";
    } else {
      const [i] = await db.select({ number: issues.number, title: issues.title }).from(issues).where(eq(issues.id, r.sourceId));
      label = i ? `#${i.number} ${i.title}` : "—";
    }
    out.push({
      id: r.id,
      kind: r.kind,
      sourceProject: ps.get(r.sourceProjectId)!,
      targetProject: ps.get(r.targetProjectId)!,
      label,
      createdByName: names.get(r.createdBy),
      createdAt: r.createdAt.toISOString(),
      revokedAt: r.revokedAt?.toISOString() ?? null,
    });
  }
  return out;
}

/** An active bridge into the caller's project `pid` (member of it), or 404. */
async function incoming(db: Db, pid: string, bid: string, user: User): Promise<{ a: ProjectAccess; b: Bridge }> {
  const a = await projectAccess(db, pid, user);
  if (!isUuid(bid)) throw notFound(entity());
  const [b] = await db
    .select()
    .from(projectBridges)
    .where(and(eq(projectBridges.id, bid), eq(projectBridges.targetProjectId, a.project.id), isNull(projectBridges.revokedAt)));
  if (!b || !(await makerStillAdmin(db, b))) throw notFound(entity());
  const [source] = await db.select({ archived: projects.archived }).from(projects).where(eq(projects.id, b.sourceProjectId));
  if (!source || source.archived) throw notFound(entity());
  return { a, b };
}

async function sharedFiles(db: Db, b: Bridge): Promise<{ tree: FolderTree; rows: { file: typeof files.$inferSelect; version: typeof fileVersions.$inferSelect }[] }> {
  const tree = await FolderTree.load(db, b.sourceProjectId);
  if (!tree.byId.has(b.sourceId)) return { tree, rows: [] };
  const folderIds = [b.sourceId, ...tree.descendants(b.sourceId)];
  const rows = await db
    .select({ file: files, version: fileVersions })
    .from(files)
    .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
    .where(and(eq(files.projectId, b.sourceProjectId), inArray(files.folderId, folderIds), isNull(files.deletedAt)))
    .orderBy(asc(files.name));
  // Security class (#279): a class that limits sharing or hides its files stays in its project.
  return { tree, rows: rows.filter((r) => !tree.fileClass(r.file).restrictShare && !tree.fileClass(r.file).hideFromOthers) };
}

function relative(tree: FolderTree, rootId: string, folderId: string): string {
  const chain = tree.ancestry(folderId);
  const at = chain.indexOf(rootId);
  return chain
    .slice(at + 1)
    .map((id) => tree.byId.get(id)?.name ?? "")
    .join("/");
}

function sendFile(reply: FastifyReply, stream: NodeJS.ReadableStream, name: string, size: number) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  reply.header("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  reply.header("Content-Length", String(size));
  reply.header("Content-Type", "application/octet-stream");
  return reply.send(stream);
}

export async function bridgeRoutes(api: FastifyInstance, { db, storage }: AppDeps) {
  const guard = async () => {
    if (!(await bridgesEnabled(db))) throw notFound(entity());
  };

  /** Bridges out of and into the project (administrators see both; members only what comes in). */
  api.get<{ Params: { pid: string } }>("/projects/:pid/bridges", async (req): Promise<{ outgoing: BridgeDto[]; incoming: BridgeDto[]; canManage: boolean }> => {
    await guard();
    const a = await projectAccess(db, req.params.pid, req.user!);
    const rows = await db
      .select()
      .from(projectBridges)
      .where(or(eq(projectBridges.sourceProjectId, a.project.id), eq(projectBridges.targetProjectId, a.project.id)))
      .orderBy(desc(projectBridges.createdAt));
    const active: Bridge[] = [];
    for (const r of rows) if (r.targetProjectId === a.project.id && !r.revokedAt && (await makerStillAdmin(db, r))) active.push(r);
    return {
      outgoing: a.isProjectAdmin ? await toDtos(db, rows.filter((r) => r.sourceProjectId === a.project.id)) : [],
      incoming: await toDtos(db, active),
      canManage: a.isProjectAdmin,
    };
  });

  /** Projects the caller administers, other than this one (targets of a new bridge). */
  api.get<{ Params: { pid: string } }>("/projects/:pid/bridges/targets", async (req) => {
    await guard();
    const a = await projectAccess(db, req.params.pid, req.user!);
    if (!a.isProjectAdmin) throw forbidden(msg("bridges:errors.adminBoth"));
    const user = req.user!;
    const rows = user.isAdmin
      ? await db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(eq(projects.archived, false))
      : await db
          .select({ id: projects.id, code: projects.code, name: projects.name })
          .from(projectMembers)
          .innerJoin(projects, eq(projects.id, projectMembers.projectId))
          .where(and(eq(projectMembers.userId, user.id), eq(projectMembers.isProjectAdmin, true), eq(projects.archived, false)));
    return rows.filter((p) => p.id !== a.project.id).sort((x, y) => x.code.localeCompare(y.code));
  });

  /** What can be shared from this project: its folders (paths) and issues (project administrators). */
  api.get<{ Params: { pid: string } }>("/projects/:pid/bridges/sources", async (req) => {
    await guard();
    const a = await projectAccess(db, req.params.pid, req.user!);
    if (!a.isProjectAdmin) throw forbidden(msg("bridges:errors.adminBoth"));
    const tree = await FolderTree.load(db, a.project.id);
    const folders = [...tree.byId.values()]
      .filter((f) => f.id !== a.project.rootFolderId)
      .map((f) => ({ id: f.id, path: folderDisplayPath(tree, f.id) }))
      .sort((x, y) => x.path.localeCompare(y.path, "tr"));
    const list = await db.select({ id: issues.id, number: issues.number, title: issues.title }).from(issues).where(eq(issues.projectId, a.project.id)).orderBy(desc(issues.number));
    return { folders, issues: list };
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/bridges", async (req): Promise<BridgeDto> => {
    await guard();
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z.object({ targetProjectId: z.string().uuid(), kind: z.enum(BRIDGE_KINDS), sourceId: z.string().uuid() }).parse(req.body);
    if (body.targetProjectId === a.project.id) throw badRequest(msg("bridges:errors.sameProject"));
    if (!a.isProjectAdmin || !(await isAdminOf(db, req.user!, body.targetProjectId))) throw forbidden(msg("bridges:errors.adminBoth"));
    const [target] = await db.select({ id: projects.id, archived: projects.archived }).from(projects).where(eq(projects.id, body.targetProjectId));
    if (!target || target.archived) throw notFound(msg("bridges:entities.project"));
    if (body.kind === "folder") {
      const tree = await FolderTree.load(db, a.project.id);
      if (!tree.byId.has(body.sourceId)) throw notFound(msg("bridges:entities.folder"));
    } else {
      const [i] = await db.select({ id: issues.id }).from(issues).where(and(eq(issues.id, body.sourceId), eq(issues.projectId, a.project.id)));
      if (!i) throw notFound(msg("bridges:entities.issue"));
    }
    const [dup] = await db
      .select({ id: projectBridges.id })
      .from(projectBridges)
      .where(and(eq(projectBridges.sourceProjectId, a.project.id), eq(projectBridges.targetProjectId, body.targetProjectId), eq(projectBridges.sourceId, body.sourceId), isNull(projectBridges.revokedAt)));
    if (dup) throw conflict(msg("bridges:errors.exists"));
    const [row] = await db
      .insert(projectBridges)
      .values({ sourceProjectId: a.project.id, targetProjectId: body.targetProjectId, kind: body.kind, sourceId: body.sourceId, createdBy: a.user.id })
      .returning();
    for (const projectId of [a.project.id, body.targetProjectId])
      await audit(db, { projectId, userId: a.user.id, action: "bridge.created", targetType: "project_bridge", targetId: row!.id, details: { kind: body.kind, source: a.project.id, target: body.targetProjectId } });
    return (await toDtos(db, [row!]))[0]!;
  });

  /** Revoke: administrators of either project. */
  api.delete<{ Params: { pid: string; bid: string } }>("/projects/:pid/bridges/:bid", async (req) => {
    await guard();
    const a = await projectAccess(db, req.params.pid, req.user!);
    if (!a.isProjectAdmin) throw forbidden(msg("bridges:errors.adminBoth"));
    if (!isUuid(req.params.bid)) throw notFound(entity());
    const [b] = await db
      .select()
      .from(projectBridges)
      .where(and(eq(projectBridges.id, req.params.bid), or(eq(projectBridges.sourceProjectId, a.project.id), eq(projectBridges.targetProjectId, a.project.id)), isNull(projectBridges.revokedAt)));
    if (!b) throw notFound(entity());
    await db.update(projectBridges).set({ revokedAt: new Date(), revokedBy: a.user.id }).where(eq(projectBridges.id, b.id));
    for (const projectId of [b.sourceProjectId, b.targetProjectId])
      await audit(db, { projectId, userId: a.user.id, action: "bridge.revoked", targetType: "project_bridge", targetId: b.id, details: { kind: b.kind } });
    return { ok: true };
  });

  /** The files of a shared folder (current versions), read from the target project. */
  api.get<{ Params: { pid: string; bid: string } }>("/projects/:pid/bridges/:bid/files", async (req): Promise<BridgeFileDto[]> => {
    await guard();
    const { b } = await incoming(db, req.params.pid, req.params.bid, req.user!);
    if (b.kind !== "folder") throw notFound(entity());
    const { tree, rows } = await sharedFiles(db, b);
    return rows.map(({ file, version }) => ({
      fileId: file.id,
      name: file.name,
      path: relative(tree, b.sourceId, file.folderId),
      version: version.version,
      revision: version.revisionCode,
      size: version.size,
      uploadedAt: version.uploadedAt.toISOString(),
    }));
  });

  api.get<{ Params: { pid: string; bid: string; fid: string } }>("/projects/:pid/bridges/:bid/files/:fid/download", async (req, reply) => {
    await guard();
    const { a, b } = await incoming(db, req.params.pid, req.params.bid, req.user!);
    if (b.kind !== "folder" || !isUuid(req.params.fid)) throw notFound(msg("bridges:entities.file"));
    const hit = (await sharedFiles(db, b)).rows.find((r) => r.file.id === req.params.fid);
    if (!hit) throw notFound(msg("bridges:entities.file"));
    for (const projectId of [b.sourceProjectId, a.project.id])
      await audit(db, { projectId, userId: a.user.id, action: "file.downloaded", targetType: "file", targetId: hit.file.id, details: { version: hit.version.version, via: "bridge", bridge: b.id } });
    return sendFile(reply, storage.get(hit.version.storageKey), hit.file.name, hit.version.size);
  });

  /** The shared issue, read-only, with its comments. */
  api.get<{ Params: { pid: string; bid: string } }>("/projects/:pid/bridges/:bid/issue", async (req): Promise<BridgeIssueDto> => {
    await guard();
    const { b } = await incoming(db, req.params.pid, req.params.bid, req.user!);
    if (b.kind !== "issue") throw notFound(entity());
    const [i] = await db.select().from(issues).where(and(eq(issues.id, b.sourceId), eq(issues.projectId, b.sourceProjectId)));
    if (!i) throw notFound(msg("bridges:entities.issue"));
    const comments = await db.select().from(issueComments).where(eq(issueComments.issueId, i.id)).orderBy(asc(issueComments.createdAt));
    const names = await userNames(db, comments.map((c) => c.authorId));
    return {
      number: i.number,
      title: i.title,
      description: i.description,
      status: i.status,
      priority: i.priority,
      dueDate: i.dueDate ?? null,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
      comments: comments.map((c) => ({ author: c.importedAuthor ?? names.get(c.authorId) ?? "—", body: c.body, createdAt: c.createdAt.toISOString() })),
    };
  });
}
