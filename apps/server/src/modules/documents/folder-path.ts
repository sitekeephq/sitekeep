import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { validateName } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest } from "../../core/platform/http.js";
import { FolderTree, projectAccess, requireAction } from "../../core/security/access.js";
import { files, folders } from "../../db/schema.js";
import { msg, requestLanguage } from "../../i18n/index.js";
import { effectiveDefinitions } from "./attributes.js";
import { cleanFileName } from "./mapper.js";
import { standardForFolder } from "./naming-routes.js";

/** Most folders one request may create (a dropped folder tree). */
export const MAX_NEW_FOLDERS = 500;
const MAX_ITEMS = 2000;
const MAX_DEPTH = 20;

/** A folder name from a dropped path segment: characters a folder name cannot hold become "_". */
export function folderSegment(raw: string): string {
  const name = raw.normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 200);
  return name && name !== "." && name !== ".." ? name : "_";
}

const key = (s: string) => s.normalize("NFC").toLocaleLowerCase("tr-TR");
const pathsSchema = z.array(z.array(z.string().max(500)).max(MAX_DEPTH)).min(1).max(MAX_ITEMS);

/**
 * Folder upload: the folders under a target folder that a dropped or picked folder needs, and the check of the files
 * before anything is stored.
 *   POST /projects/:pid/folders/:fid/ensure-path    creates the missing folders (needs "manage" on the parent)
 *   POST /projects/:pid/folders/:fid/upload-preview naming check, new version, required attributes per file
 */
export async function folderPathRoutes(api: FastifyInstance, { db }: AppDeps): Promise<void> {
  api.post<{ Params: { pid: string; fid: string } }>("/projects/:pid/folders/:fid/ensure-path", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z.object({ paths: pathsSchema }).parse(req.body);
    const tree = await FolderTree.load(db, a.project.id);
    requireAction(tree, a, req.params.fid, "upload");
    const cache = new Map<string, string>(); // "parentId\0name" -> folder id
    let created = 0;
    const out: { path: string[]; id: string }[] = [];
    for (const raw of body.paths) {
      const segments = raw.map(folderSegment);
      let parentId = req.params.fid;
      for (const name of segments) {
        const ck = `${parentId}\0${key(name)}`;
        let id = cache.get(ck);
        if (!id) {
          const existing = (tree.children.get(parentId) ?? []).find((c) => key(tree.displayName(c.id)) === key(name) || key(c.name) === key(name));
          if (existing) {
            // A folder that exists but is closed to the caller is not theirs to put files into.
            if (!tree.permission(a.principal, existing.id).canUpload) throw badRequest(msg("documents:upload.folderNotAllowed", { name }));
            id = existing.id;
          } else {
            requireAction(tree, a, parentId, "manage");
            if (++created > MAX_NEW_FOLDERS) throw badRequest(msg("documents:upload.tooManyFolders", { max: MAX_NEW_FOLDERS }));
            const [row] = await db
              .insert(folders)
              .values({ projectId: a.project.id, parentId, name, createdBy: a.user.id })
              .returning();
            id = row!.id;
            // The next lookups see the new folder; it inherits grants and the naming standard from its parent.
            tree.children.set(parentId, [...(tree.children.get(parentId) ?? []), row!]);
            tree.byId.set(row!.id, row!);
            await audit(db, {
              projectId: a.project.id,
              userId: a.user.id,
              action: "folder.created",
              targetType: "folder",
              targetId: id,
              details: { name, parentId, source: "folder_upload" },
            });
          }
          cache.set(ck, id);
        }
        parentId = id;
      }
      out.push({ path: segments, id: parentId });
    }
    return { folders: out, created };
  });

  api.post<{ Params: { pid: string; fid: string } }>("/projects/:pid/folders/:fid/upload-preview", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const body = z
      .object({
        items: z.array(z.object({ dir: z.array(z.string().max(500)).max(MAX_DEPTH).default([]), name: z.string().min(1).max(500) })).min(1).max(MAX_ITEMS),
      })
      .parse(req.body);
    const tree = await FolderTree.load(db, a.project.id);
    requireAction(tree, a, req.params.fid, "upload");
    const lang = requestLanguage(req);
    const standards = new Map<string, Awaited<ReturnType<typeof standardForFolder>>>();
    const defs = new Map<string, Awaited<ReturnType<typeof effectiveDefinitions>>>();
    const present = new Map<string, Map<string, { currentVersion: number; attributes: Record<string, string> }>>();
    const results = [];
    for (const item of body.items) {
      // Walk down as far as the folders exist; the rest of the path is created on upload.
      let at = req.params.fid;
      let missing = 0;
      for (const raw of item.dir) {
        if (missing) {
          missing++;
          continue;
        }
        const name = folderSegment(raw);
        const next = (tree.children.get(at) ?? []).find((c) => key(tree.displayName(c.id)) === key(name) || key(c.name) === key(name));
        if (next) at = next.id;
        else missing = 1;
      }
      if (!standards.has(at)) standards.set(at, await standardForFolder(db, tree, at));
      if (!defs.has(at)) defs.set(at, await effectiveDefinitions(db, tree, at));
      const standard = standards.get(at)!;
      const name = cleanFileName(item.name);
      const errors = !name ? [msg("documents:errors.invalidFileName")] : [];
      const checked = name && standard ? validateName(standard, name, lang) : null;
      let existing: { currentVersion: number; attributes: Record<string, string> } | undefined;
      if (!missing && name) {
        if (!present.has(at)) {
          const rows = await db.select().from(files).where(and(eq(files.folderId, at), isNull(files.deletedAt)));
          present.set(at, new Map(rows.map((r) => [key(r.name), { currentVersion: r.currentVersion, attributes: r.attributes }])));
        }
        existing = present.get(at)!.get(key(name));
      }
      const required = (defs.get(at) ?? []).filter((d) => d.required).map((d) => d.name);
      results.push({
        dir: item.dir.map(folderSegment),
        name: item.name,
        newFolder: missing > 0,
        nameErrors: checked ? checked.errors : [],
        invalidName: errors.length > 0,
        nextVersion: existing ? existing.currentVersion + 1 : null,
        requiredAttributes: required,
        // Already on the file when this becomes its next version.
        missingRequired: required.filter((r) => !existing?.attributes[r]),
      });
    }
    return { standards: [...new Set([...standards.values()].map((s) => s?.name).filter(Boolean))], results };
  });
}
