/**
 * Fotoğraflar (#207): the project's photos in one gallery — issue photos, image files of the
 * document store and form photos (Field module, capability field.forms.photos) — with date, location
 * (the record's linked location) and tags. Only what the caller may see: issues of the project
 * (Sorunlar module on), files in folders they may view, forms of the project (Formlar module on).
 * Tags: whoever may change the issue (project admin, creator, assignee), edit the file's folder or
 * change the form (project admin, author, assignee).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, isImageFileName, normalizePhotoTag, type PhotoDto, type PhotoListDto } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { FolderTree, projectAccess, type ProjectAccess } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest, forbidden, notFound } from "../../core/platform/http.js";
import { fileVersions, files, issuePhotos, issues, locationLinks, locations, photoTags } from "../../db/schema.js";
import { msg, requestLanguage } from "../../i18n/index.js";
import { projectModules } from "../../projects/modules.js";
import { capability } from "../../sdk/capabilities.js";
import { folderPath } from "../../workflow/chain-service.js";

/** Most photos one answer carries (newest first). */
const LIMIT = 1000;

const query = z.object({
  source: z.enum(["issue", "file", "form"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  tag: z.string().max(40).optional(),
  location: z.string().uuid().optional(),
});

function issueEditor(a: ProjectAccess, issue: { createdBy: string | null; assigneeUserId: string | null }): boolean {
  return a.isProjectAdmin || issue.createdBy === a.user.id || issue.assigneeUserId === a.user.id;
}

export async function photoRoutes(api: FastifyInstance, { db }: AppDeps) {
  /** Photos the caller may see, newest first, with tags and locations; filters: source, from, to, tag, location. */
  async function visiblePhotos(a: ProjectAccess, lang: string): Promise<PhotoDto[]> {
    const pid = a.project.id;
    const out: (PhotoDto & { targetKind: "issue" | "file" | "form"; targetId: string })[] = [];
    if (projectModules(a.project).issues) {
      const rows = await db
        .select({ p: issuePhotos, i: issues })
        .from(issuePhotos)
        .innerJoin(issues, eq(issues.id, issuePhotos.issueId))
        .where(eq(issues.projectId, pid))
        .orderBy(desc(issuePhotos.createdAt))
        .limit(LIMIT * 2);
      for (const { p, i } of rows)
        out.push({
          key: `issue:${p.id}`,
          source: "issue",
          title: `#${i.number} ${i.title}`,
          subtitle: null,
          takenAt: p.createdAt.toISOString(),
          locationId: null,
          locationName: null,
          tags: [],
          url: `/api/v1/projects/${pid}/issues/${i.id}/photos/${p.id}`,
          link: `/projects/${pid}/issues/${i.id}`,
          canTag: issueEditor(a, i),
          targetKind: "issue",
          targetId: i.id,
        });
    }
    const formPhotos = capability("field.forms")?.photos;
    if (formPhotos && projectModules(a.project).forms) {
      for (const p of await formPhotos(db, a, LIMIT))
        out.push({
          key: `form:${p.attachmentId}`,
          source: "form",
          title: p.title,
          subtitle: p.itemLabel,
          takenAt: p.takenAt.toISOString(),
          locationId: null,
          locationName: null,
          tags: [],
          url: p.url,
          link: p.link,
          canTag: p.canTag,
          targetKind: "form",
          targetId: p.formId,
        });
    }
    const tree = await FolderTree.load(db, pid);
    const fileRows = await db
      .select({ f: files, v: fileVersions })
      .from(files)
      .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
      .where(and(eq(files.projectId, pid), isNull(files.deletedAt)))
      .orderBy(desc(fileVersions.uploadedAt));
    for (const { f, v } of fileRows) {
      if (!isImageFileName(f.name) || !tree.byId.has(f.folderId) || tree.fileRestricted(a.principal, f, "hideFromOthers")) continue;
      const level = tree.permission(a.principal, f.folderId).level;
      if (!can(level, "view")) continue;
      out.push({
        key: `file:${f.id}`,
        source: "file",
        title: f.name,
        subtitle: folderPath(tree, f.folderId, lang),
        takenAt: v.uploadedAt.toISOString(),
        locationId: null,
        locationName: null,
        tags: [],
        url: `/api/v1/projects/${pid}/versions/${v.id}/content`,
        link: `/projects/${pid}/files/${f.folderId}?file=${f.id}`,
        canTag: can(level, "edit"),
        targetKind: "file",
        targetId: f.id,
      });
      if (out.length >= LIMIT * 3) break;
    }
    // Locations of the records (an issue's or a file's first linked location).
    const ids = [...new Set(out.map((x) => x.targetId))];
    if (ids.length) {
      const links = await db
        .select({ kind: locationLinks.kind, targetId: locationLinks.targetId, id: locations.id, name: locations.name })
        .from(locationLinks)
        .innerJoin(locations, eq(locations.id, locationLinks.locationId))
        .where(and(eq(locationLinks.projectId, pid), inArray(locationLinks.targetId, ids)));
      const byTarget = new Map(links.map((l) => [`${l.kind}:${l.targetId}`, l]));
      for (const x of out) {
        const l = byTarget.get(`${x.targetKind}:${x.targetId}`);
        if (l) [x.locationId, x.locationName] = [l.id, l.name];
      }
    }
    const tags = await db.select().from(photoTags).where(eq(photoTags.projectId, pid));
    const byKey = new Map<string, string[]>();
    for (const t of tags) byKey.set(t.photoKey, [...(byKey.get(t.photoKey) ?? []), t.tag]);
    return out
      .map(({ targetKind: _k, targetId: _t, ...x }) => ({ ...x, tags: (byKey.get(x.key) ?? []).sort((p, q) => p.localeCompare(q, "tr")) }))
      .sort((p, q) => q.takenAt.localeCompare(p.takenAt));
  }

  api.get<{ Params: { pid: string }; Querystring: Record<string, string | undefined> }>("/projects/:pid/photos", async (req): Promise<PhotoListDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const q = query.parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== "" && v !== undefined)));
    const all = await visiblePhotos(a, requestLanguage(req));
    const items = all.filter(
      (x) =>
        (!q.source || x.source === q.source) &&
        (!q.from || x.takenAt.slice(0, 10) >= q.from) &&
        (!q.to || x.takenAt.slice(0, 10) <= q.to) &&
        (!q.tag || x.tags.includes(q.tag)) &&
        (!q.location || x.locationId === q.location),
    );
    const locs = new Map<string, string>();
    for (const x of all) if (x.locationId && x.locationName) locs.set(x.locationId, x.locationName);
    return {
      items: items.slice(0, LIMIT),
      tags: [...new Set(all.flatMap((x) => x.tags))].sort((p, q) => p.localeCompare(q, "tr")),
      locations: [...locs].map(([id, name]) => ({ id, name })).sort((p, q) => p.name.localeCompare(q.name, "tr")),
      truncated: items.length > LIMIT,
    };
  });

  /** Replaces the tags of one photo (the caller must be allowed to change its record). */
  api.put<{ Params: { pid: string } }>("/projects/:pid/photos/tags", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z.object({ key: z.string().max(80), tags: z.array(z.string().max(80)).max(30) }).parse(req.body);
    const [kind, id] = body.key.split(":");
    if ((kind !== "issue" && kind !== "file" && kind !== "form") || !id || !/^[0-9a-f-]{36}$/.test(id)) throw badRequest(msg("coordination:errors.photoKey"));
    if (kind === "form") {
      const one = capability("field.forms")?.photo;
      const p = one && projectModules(a.project).forms ? await one(db, a, id) : null;
      if (!p) throw notFound(msg("coordination:entities.photo"));
      if (!p.canTag) throw forbidden(msg("coordination:errors.formPhotoTagRole"));
    } else if (kind === "issue") {
      const [row] = await db
        .select({ i: issues })
        .from(issuePhotos)
        .innerJoin(issues, eq(issues.id, issuePhotos.issueId))
        .where(and(eq(issuePhotos.id, id), eq(issues.projectId, a.project.id)));
      if (!row) throw notFound(msg("coordination:entities.photo"));
      if (!issueEditor(a, row.i)) throw forbidden(msg("coordination:errors.issueEditRole"));
    } else {
      const [f] = await db.select().from(files).where(and(eq(files.id, id), eq(files.projectId, a.project.id), isNull(files.deletedAt)));
      if (!f || !isImageFileName(f.name)) throw notFound(msg("coordination:entities.photo"));
      const tree = await FolderTree.load(db, a.project.id);
      const level = tree.permission(a.principal, f.folderId).level;
      if (!can(level, "view") || tree.fileRestricted(a.principal, f, "hideFromOthers")) throw notFound(msg("coordination:entities.photo"));
      if (!can(level, "edit")) throw forbidden(msg("coordination:errors.photoTagRole"));
    }
    const tags = [...new Set(body.tags.map(normalizePhotoTag).filter(Boolean))];
    await db.transaction(async (tx) => {
      await tx.delete(photoTags).where(and(eq(photoTags.projectId, a.project.id), eq(photoTags.photoKey, body.key)));
      if (tags.length) await tx.insert(photoTags).values(tags.map((tag) => ({ projectId: a.project.id, photoKey: body.key, tag, createdBy: a.user.id })));
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "photo.tags_changed",
      targetType: kind,
      targetId: id,
      details: { tags },
    });
    return { key: body.key, tags };
  });
}
