import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { foldTr, type FolderSearchHitDto } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { FolderTree, projectAccess } from "../../core/security/access.js";

/**
 * GET /projects/:pid/folders/search?q=&upload=1&limit=: the folders the caller can see whose name or path
 * contains the text (case and the Turkish dotted / dotless I folded). One call for the whole tree, so the folder tree's search and the
 * Move / Copy picker need no request per folder (a project can have thousands of folders).
 */
export async function folderSearchRoutes(api: FastifyInstance, { db }: AppDeps): Promise<void> {
  api.get<{ Params: { pid: string } }>("/projects/:pid/folders/search", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const q = z
      .object({
        q: z.string().trim().max(200).default(""),
        upload: z.enum(["0", "1"]).default("0"),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    const tree = await FolderTree.load(db, a.project.id);
    const needle = foldTr(q.q);
    const hits: FolderSearchHitDto[] = [];
    let total = 0;
    // Depth-first in name order, so results read like the tree.
    const walk = (parentId: string | null, path: string[]) => {
      for (const f of tree.children.get(parentId) ?? []) {
        if (!tree.visible(a.principal, f.id)) continue;
        const names = [...path, tree.displayName(f.id)];
        const perm = tree.permission(a.principal, f.id);
        const matches = !needle || foldTr(names.join(" / ")).includes(needle);
        if (matches && (q.upload === "0" || perm.canUpload)) {
          total++;
          if (hits.length < q.limit) hits.push({ id: f.id, name: names[names.length - 1]!, parentId: f.parentId, path: names, canUpload: perm.canUpload });
        }
        walk(f.id, names);
      }
    };
    walk(null, []);
    return { folders: hits, total };
  });
}
