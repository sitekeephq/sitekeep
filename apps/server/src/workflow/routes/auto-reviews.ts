/**
 * Automatic review start rules (#213): Project Settings → "Otomatik İnceleme Kuralları".
 * Project administrators list, create, change, switch off, delete and test rules; the folder
 * picker can add many folders at once by a path pattern (Forma: a rule on every discipline's
 * "Shared for Review" folders).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AUTO_REVIEW_EVENTS,
  folderPathMatcher,
  renderAutoReviewTitle,
  type AutoReviewRuleDto,
  type AutoReviewRunDto,
  type AutoReviewTestDto,
} from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest, notFound } from "../../core/platform/http.js";
import { FolderTree, isUuid, projectAccess, requireProjectAdmin, userNames } from "../../core/security/access.js";
import type { Db } from "../../db/index.js";
import { autoReviewItems, autoReviewRuleFolders, autoReviewRules, files, workflowTemplates } from "../../db/schema.js";
import { msg, render, requestLanguage } from "../../i18n/index.js";
import { fileFieldValues } from "../chain.js";
import { StandardCache, folderPath } from "../chain-service.js";
import { AUTO_REVIEW_JOB, runAutoReviewJob, type AutoReviewRuleRow } from "../auto-review.js";

const ruleShape = {
  name: z.string().trim().min(1).max(200),
  enabled: z.boolean().optional(),
  folderIds: z.array(z.string().uuid()).min(1).max(2000),
  includeSubfolders: z.boolean().optional(),
  events: z.array(z.enum(AUTO_REVIEW_EVENTS as ["upload", "version", "copy", "move"])).min(1),
  templateId: z.string().uuid(),
  titlePattern: z.string().trim().max(300).nullable().optional(),
  initiator: z.enum(["uploader", "owner"]).optional(),
};
const createSchema = z.object(ruleShape);
const updateSchema = z.object({
  ...Object.fromEntries(Object.entries(ruleShape).map(([k, v]) => [k, v.optional()])),
  /** Adds folders to the rule's list (the bulk helper), next to replacing it with folderIds. */
  addFolderIds: z.array(z.string().uuid()).max(2000).optional(),
}) as z.ZodType<Partial<z.infer<typeof createSchema>> & { addFolderIds?: string[] }>;
const testSchema = z.object({
  folderIds: z.array(z.string().uuid()).max(2000),
  includeSubfolders: z.boolean().optional(),
  templateId: z.string().uuid().optional(),
  titlePattern: z.string().max(300).nullable().optional(),
  name: z.string().max(200).optional(),
});

/** Path of a folder from the project root, without the root ("01-TASARIM/01-Paylaşılan/02_HAT"). */
function relativePath(tree: FolderTree, id: string): string {
  return tree
    .ancestry(id)
    .slice(1)
    .map((x) => tree.get(x).name)
    .join("/");
}

export async function autoReviewRoutes(api: FastifyInstance, deps: AppDeps) {
  const { db, jobs } = deps;
  jobs.register(AUTO_REVIEW_JOB, (job) => runAutoReviewJob({ db, jobs }, job), { lane: "interactive" });

  const load = async (projectId: string, id: string) => {
    if (!isUuid(id)) throw notFound(msg("workflow:autoReview.entity"));
    const [row] = await db
      .select()
      .from(autoReviewRules)
      .where(and(eq(autoReviewRules.id, id), eq(autoReviewRules.projectId, projectId)));
    if (!row) throw notFound(msg("workflow:autoReview.entity"));
    return row;
  };

  const checkRefs = async (projectId: string, tree: FolderTree, folderIds: string[] | undefined, templateId: string | undefined) => {
    if (folderIds) for (const id of folderIds) if (!tree.byId.has(id)) throw notFound(msg("documents:entities.folder"));
    if (templateId) {
      const [t] = await db
        .select({ id: workflowTemplates.id })
        .from(workflowTemplates)
        .where(
          and(
            eq(workflowTemplates.id, templateId),
            eq(workflowTemplates.projectId, projectId),
            eq(workflowTemplates.kind, "review"),
            isNull(workflowTemplates.archivedAt),
          ),
        );
      if (!t) throw notFound(msg("workflow:entities.reviewTemplate"));
    }
  };

  api.get<{ Params: { pid: string } }>("/projects/:pid/auto-review-rules", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const rules = await db
      .select()
      .from(autoReviewRules)
      .where(eq(autoReviewRules.projectId, a.project.id))
      .orderBy(autoReviewRules.createdAt);
    return toDtos(db, rules);
  });

  api.get<{ Params: { pid: string; id: string } }>("/projects/:pid/auto-review-rules/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const [dto] = await toDtos(db, [await load(a.project.id, req.params.id)]);
    return dto;
  });

  /** Recent runs of a rule: what it picked up and what became of it. */
  api.get<{ Params: { pid: string; id: string } }>("/projects/:pid/auto-review-rules/:id/runs", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const rule = await load(a.project.id, req.params.id);
    const rows = await db
      .select({ item: autoReviewItems, name: files.name })
      .from(autoReviewItems)
      .innerJoin(files, eq(files.id, autoReviewItems.fileId))
      .where(eq(autoReviewItems.ruleId, rule.id))
      .orderBy(desc(autoReviewItems.createdAt))
      .limit(100);
    const names = await userNames(db, rows.map((r) => r.item.actorId));
    return rows.map((r) => ({
      id: r.item.id,
      fileId: r.item.fileId,
      fileName: r.name,
      event: r.item.event,
      actorName: r.item.actorId ? (names.get(r.item.actorId) ?? null) : null,
      status: r.item.status,
      reviewId: r.item.reviewId,
      error: r.item.error,
      at: r.item.createdAt.toISOString(),
    }));
  });

  api.post<{ Params: { pid: string } }>("/projects/:pid/auto-review-rules", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const body = createSchema.parse(req.body);
    const tree = await FolderTree.load(db, a.project.id);
    await checkRefs(a.project.id, tree, body.folderIds, body.templateId);
    const folderIds = [...new Set(body.folderIds)];
    const row = await db.transaction(async (tx) => {
      const [r] = await tx
        .insert(autoReviewRules)
        .values({
          projectId: a.project.id,
          name: body.name,
          enabled: body.enabled ?? true,
          includeSubfolders: body.includeSubfolders ?? false,
          events: [...new Set(body.events)],
          templateId: body.templateId,
          titlePattern: body.titlePattern?.trim() || null,
          initiator: body.initiator ?? "uploader",
          ownerId: a.user.id,
        })
        .returning();
      await tx.insert(autoReviewRuleFolders).values(folderIds.map((folderId) => ({ ruleId: r!.id, folderId })));
      return r!;
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "auto_review_rule.created",
      targetType: "auto_review_rule",
      targetId: row.id,
      details: { name: row.name, folders: folderIds.length, events: row.events, templateId: row.templateId, initiator: row.initiator, enabled: row.enabled },
    });
    const [dto] = await toDtos(db, [row]);
    return dto;
  });

  api.patch<{ Params: { pid: string; id: string } }>("/projects/:pid/auto-review-rules/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const rule = await load(a.project.id, req.params.id);
    const body = updateSchema.parse(req.body);
    const tree = await FolderTree.load(db, a.project.id);
    await checkRefs(a.project.id, tree, [...(body.folderIds ?? []), ...(body.addFolderIds ?? [])], body.templateId);
    const { folderIds, addFolderIds, titlePattern, events, ...rest } = body;
    const row = await db.transaction(async (tx) => {
      const [r] = await tx
        .update(autoReviewRules)
        .set({
          ...rest,
          ...(events ? { events: [...new Set(events)] } : {}),
          ...(titlePattern !== undefined ? { titlePattern: titlePattern?.trim() || null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(autoReviewRules.id, rule.id))
        .returning();
      if (folderIds) {
        if (!folderIds.length) throw badRequest(msg("workflow:autoReview.errors.noFolders"));
        await tx.delete(autoReviewRuleFolders).where(eq(autoReviewRuleFolders.ruleId, rule.id));
        await tx.insert(autoReviewRuleFolders).values([...new Set(folderIds)].map((folderId) => ({ ruleId: rule.id, folderId })));
      }
      if (addFolderIds?.length)
        await tx
          .insert(autoReviewRuleFolders)
          .values([...new Set(addFolderIds)].map((folderId) => ({ ruleId: rule.id, folderId })))
          .onConflictDoNothing();
      return r!;
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "auto_review_rule.updated",
      targetType: "auto_review_rule",
      targetId: rule.id,
      details: {
        name: row.name,
        ...rest,
        ...(events ? { events } : {}),
        ...(titlePattern !== undefined ? { titlePattern } : {}),
        ...(folderIds ? { folders: folderIds.length } : {}),
        ...(addFolderIds?.length ? { addedFolders: addFolderIds.length } : {}),
      },
    });
    const [dto] = await toDtos(db, [row]);
    return dto;
  });

  api.delete<{ Params: { pid: string; id: string } }>("/projects/:pid/auto-review-rules/:id", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const rule = await load(a.project.id, req.params.id);
    await db.delete(autoReviewRules).where(eq(autoReviewRules.id, rule.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "auto_review_rule.deleted",
      targetType: "auto_review_rule",
      targetId: rule.id,
      details: { name: rule.name },
    });
    return { ok: true };
  });

  /** Folders whose path from the project root matches a pattern ("*" in a name, "**" for any folders). */
  api.post<{ Params: { pid: string } }>("/projects/:pid/auto-review-rules/folders-by-path", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const body = z.object({ pattern: z.string().trim().min(1).max(500) }).parse(req.body);
    const tree = await FolderTree.load(db, a.project.id);
    const match = folderPathMatcher(body.pattern);
    const lang = requestLanguage(req);
    const out = [...tree.byId.values()]
      .filter((f) => f.parentId !== null && match(relativePath(tree, f.id)))
      .map((f) => ({ id: f.id, path: folderPath(tree, f.id, lang) }))
      .sort((x, y) => x.path.localeCompare(y.path, "tr"));
    return { total: out.length, folders: out.slice(0, 2000) };
  });

  /** Which folders and files would trigger a rule (saved or being edited), and the title it would give. */
  api.post<{ Params: { pid: string } }>("/projects/:pid/auto-review-rules/test", async (req): Promise<AutoReviewTestDto> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const body = testSchema.parse(req.body);
    const lang = requestLanguage(req);
    const tree = await FolderTree.load(db, a.project.id);
    const problems: string[] = [];
    const direct = new Set(body.folderIds.filter((id) => tree.byId.has(id)));
    if (direct.size < body.folderIds.length) problems.push(render(lang, msg("workflow:autoReview.errors.foldersGone")));
    const all = new Set(direct);
    if (body.includeSubfolders) for (const id of direct) for (const d of tree.descendants(id)) all.add(d);
    const folders = [...all]
      .map((id) => ({ id, path: folderPath(tree, id, lang), direct: direct.has(id) }))
      .sort((x, y) => x.path.localeCompare(y.path, "tr"));
    const ids = [...all];
    const live = ids.length
      ? await db
          .select({ id: files.id, name: files.name, folderId: files.folderId, attributes: files.attributes })
          .from(files)
          .where(and(inArray(files.folderId, ids), isNull(files.deletedAt)))
          .orderBy(files.name)
      : [];
    let template: typeof workflowTemplates.$inferSelect | undefined;
    if (body.templateId) {
      [template] = await db
        .select()
        .from(workflowTemplates)
        .where(and(eq(workflowTemplates.id, body.templateId), eq(workflowTemplates.projectId, a.project.id)));
      if (!template || template.archivedAt) problems.push(render(lang, msg("workflow:autoReview.errors.templateGone")));
    }
    let sampleTitle: string | null = null;
    const sample = live[0];
    if (sample || body.titlePattern) {
      const standards = new StandardCache(db, tree);
      sampleTitle =
        renderAutoReviewTitle(body.titlePattern ?? "", {
          files: sample ? [sample.name] : ["…"],
          folder: sample ? tree.displayName(sample.folderId, lang) : (folders[0]?.path ?? ""),
          date: new Date(),
          rule: body.name ?? "",
          fields: sample ? fileFieldValues(sample.name, sample.attributes, await standards.get(sample.folderId)) : {},
        }) || (template?.chainConfig?.namePattern ? null : body.name || null);
    }
    return {
      folders,
      files: live.slice(0, 50).map((f) => ({ id: f.id, name: f.name, folderPath: folderPath(tree, f.folderId, lang) })),
      filesTotal: live.length,
      sampleTitle,
      problems,
    };
  });
}

async function toDtos(db: Db, rules: AutoReviewRuleRow[]): Promise<AutoReviewRuleDto[]> {
  if (!rules.length) return [];
  const ids = rules.map((r) => r.id);
  const links = await db.select().from(autoReviewRuleFolders).where(inArray(autoReviewRuleFolders.ruleId, ids));
  const templates = await db
    .select({ id: workflowTemplates.id, name: workflowTemplates.name })
    .from(workflowTemplates)
    .where(inArray(workflowTemplates.id, [...new Set(rules.map((r) => r.templateId))]));
  const tName = new Map(templates.map((t) => [t.id, t.name]));
  const owners = await userNames(db, rules.map((r) => r.ownerId));
  const recent = await db
    .select()
    .from(autoReviewItems)
    .where(inArray(autoReviewItems.ruleId, ids))
    .orderBy(desc(autoReviewItems.createdAt))
    .limit(500);
  const lastRun = (ruleId: string): AutoReviewRunDto | null => {
    const mine = recent.filter((i) => i.ruleId === ruleId);
    const last = mine[0];
    if (!last) return null;
    const same = mine.filter((i) => (last.jobId ? i.jobId === last.jobId : i.id === last.id));
    return {
      at: (last.doneAt ?? last.createdAt).toISOString(),
      status: last.status,
      files: same.length,
      reviewId: last.reviewId,
      error: last.error,
    };
  };
  return rules.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    enabled: r.enabled,
    folderIds: links.filter((l) => l.ruleId === r.id).map((l) => l.folderId),
    includeSubfolders: r.includeSubfolders,
    events: r.events,
    templateId: r.templateId,
    templateName: tName.get(r.templateId) ?? null,
    titlePattern: r.titlePattern,
    initiator: r.initiator,
    ownerId: r.ownerId,
    ownerName: owners.get(r.ownerId) ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    lastRun: lastRun(r.id),
  }));
}
