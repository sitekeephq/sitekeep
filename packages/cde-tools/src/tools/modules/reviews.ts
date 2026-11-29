import { z } from "zod";
import type { CdeCall } from "../../core/types.js";
import type { ToolAdder } from "../../core/define.js";
import { clean, cut, day, qs, type Any, type Row } from "../../format/common.js";
import { capList } from "../../format/lists.js";
import { chainText } from "../../format/workflow.js";

const REVIEW_STATUS_TR: Record<string, string> = { running: "sürüyor", completed: "tamamlandı", cancelled: "iptal" };

export function registerReviewTools(tool: ToolAdder, call: CdeCall): void {
  const id = (what: string) => z.string().uuid().describe(what);
  const pid = id("Project id (from cde_projects_list).");
  const wid = id("Work id (from cde_works_list).");
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// ---- Reviews -----------------------------------------------------------------------------

tool(
  "cde_reviews_list",
  "Lists document reviews (approval workflows): status, current step, step due date, file count, whether it is my turn.",
  { projectId: pid, status: z.enum(["running", "completed", "cancelled"]).optional(), mine: z.boolean().optional().describe("Only reviews waiting for me") },
  async (a) => {
    const rows = await call<Any[]>("GET", `/projects/${a.projectId}/reviews${qs({ status: a.status, mine: a.mine })}`);
    const list = capList(
      rows.map((r) => {
        const running = r.status === "running";
        return clean({
          id: r.id,
          number: r.number,
          code: r.code,
          name: r.name,
          status: REVIEW_STATUS_TR[r.status] ?? r.status,
          step: running ? r.stepName : undefined,
          stepDue: running ? day(r.stepDueAt) : undefined,
          overdue: running && !!r.overdue,
          files: r.fileCount,
          by: r.startedByName,
          started: day(r.createdAt),
          completed: day(r.completedAt),
          myTurn: !!r.myTurn,
        });
      }),
      30,
    );
    return clean({ total: rows.length, reviews: list.items, more: list.more });
  },
);

tool(
  "cde_review_get",
  "Review details: steps, current step and due date, and per file the review chain status (e.g. Tasarımcı ✓ → Müşavir ⧗) and final outcome.",
  { projectId: pid, reviewId: id("Review id") },
  async (a) => {
    const r = await call<Any>("GET", `/projects/${a.projectId}/reviews/${a.reviewId}`);
    const running = r.status === "running";
    const files = capList(
      (r.files ?? []).map((f: Any) =>
        clean({ fileId: f.fileId, versionId: f.fileVersionId, name: f.fileName, v: f.version, chain: chainText(f.chain), final: f.finalLabel ?? f.finalStatus, copiedTo: f.targetPath }),
      ),
      30,
    );
    return clean({
      id: r.id,
      number: r.number,
      code: r.code,
      name: r.name,
      status: REVIEW_STATUS_TR[r.status] ?? r.status,
      template: r.templateName,
      step: running ? `${r.stepIndex + 1}/${r.stepCount} ${r.stepName ?? ""}`.trim() : undefined,
      stepDue: running ? day(r.stepDueAt) : undefined,
      overdue: running && !!r.overdue,
      steps: (r.steps ?? []).map((s: Any) => s.name),
      note: cut(r.note, 300),
      target: r.targetFolderPath,
      files: files.items,
      moreFiles: files.more,
      lastActions: (r.actions ?? []).slice(-5).map((x: Any) => clean({ at: day(x.at), kind: x.kind, by: x.userName, outcome: x.outcome, comment: cut(x.comment, 200) })),
      canAct: !!r.canAct,
    });
  },
);

// ---- Automatic review rules (#213) ---------------------------------------------------------------

const ruleEvents = z.array(z.enum(["upload", "version", "copy", "move"])).min(1);

tool(
  "cde_auto_review_rules_list",
  "Automatic review start rules of a project (project admins): folders, events (upload = new file, version = new version, copy, move), " +
    "review template, title pattern, initiator (uploader or rule owner), enabled, last run.",
  { projectId: pid },
  async (a) => {
    const rows = await call<Any[]>("GET", `/projects/${a.projectId}/auto-review-rules`);
    return rows.map((r) =>
      clean({
        id: r.id,
        name: r.name,
        enabled: r.enabled,
        folders: r.folderIds.length,
        folderIds: r.folderIds.length <= 20 ? r.folderIds : undefined,
        subfolders: r.includeSubfolders,
        events: r.events,
        template: r.templateName,
        title: r.titlePattern,
        initiator: r.initiator,
        owner: r.ownerName,
        lastRun: r.lastRun ? clean({ at: day(r.lastRun.at), status: r.lastRun.status, files: r.lastRun.files, error: cut(r.lastRun.error, 200) }) : undefined,
      }),
    );
  },
);

tool(
  "cde_auto_review_rule_save",
  "Creates (no ruleId) or changes an automatic review start rule: when a file version arrives in one of its folders by one of its events, " +
    "a review with the template starts on it; files arriving within 60 s become one review. Title placeholders: {discipline} {file} {folder} " +
    "{date} {count} {rule} and naming fields ({Disiplin}). folderPattern adds every folder whose path from the project root matches " +
    "(* inside a name, ** any folders), e.g. \"**/01-Paylaşılan (Shared for Review)/**/ARC\". Project admins only.",
  {
    projectId: pid,
    ruleId: id("Rule id to change; omit to create").optional(),
    name: z.string().min(1).max(200).optional(),
    enabled: z.boolean().optional(),
    folderIds: z.array(z.string().uuid()).optional().describe("Replaces the rule's folders"),
    folderPattern: z.string().optional().describe("Adds the folders whose path matches"),
    includeSubfolders: z.boolean().optional(),
    events: ruleEvents.optional(),
    templateId: id("Review template id").optional(),
    titlePattern: z.string().max(300).nullable().optional(),
    initiator: z.enum(["uploader", "owner"]).optional(),
  },
  async (a) => {
    let matched: string[] = [];
    if (a.folderPattern) {
      const r = await call<{ folders: { id: string }[] }>("POST", `/projects/${a.projectId}/auto-review-rules/folders-by-path`, { pattern: a.folderPattern });
      matched = r.folders.map((f) => f.id);
    }
    const body = {
      name: a.name,
      enabled: a.enabled,
      includeSubfolders: a.includeSubfolders,
      events: a.events,
      templateId: a.templateId,
      titlePattern: a.titlePattern,
      initiator: a.initiator,
    };
    const r = a.ruleId
      ? await call<Any>("PATCH", `/projects/${a.projectId}/auto-review-rules/${a.ruleId}`, { ...body, folderIds: a.folderIds, addFolderIds: matched.length ? matched : undefined })
      : await call<Any>("POST", `/projects/${a.projectId}/auto-review-rules`, { ...body, folderIds: [...new Set([...(a.folderIds ?? []), ...matched])] });
    return clean({ id: r.id, name: r.name, enabled: r.enabled, folders: r.folderIds.length, events: r.events, template: r.templateName, initiator: r.initiator, matchedByPattern: a.folderPattern ? matched.length : undefined });
  },
  { write: true },
);

tool(
  "cde_auto_review_rule_test",
  "Which folders and existing files an automatic review rule covers and the review title it would give (saved rule by ruleId, or the given folders).",
  { projectId: pid, ruleId: id("Rule id").optional(), folderIds: z.array(z.string().uuid()).optional(), includeSubfolders: z.boolean().optional(), titlePattern: z.string().optional(), templateId: id("Review template id").optional() },
  async (a) => {
    const rule = a.ruleId ? await call<Any>("GET", `/projects/${a.projectId}/auto-review-rules/${a.ruleId}`) : null;
    const r = await call<Any>("POST", `/projects/${a.projectId}/auto-review-rules/test`, {
      folderIds: a.folderIds ?? rule?.folderIds ?? [],
      includeSubfolders: a.includeSubfolders ?? rule?.includeSubfolders,
      titlePattern: a.titlePattern ?? rule?.titlePattern,
      templateId: a.templateId ?? rule?.templateId,
      name: rule?.name,
    });
    const folders = capList(r.folders.map((f: Any) => f.path), 40);
    const files = capList(r.files.map((f: Any) => `${f.folderPath} / ${f.name}`), 20);
    return clean({ folders: folders.items, moreFolders: folders.more, files: files.items, filesTotal: r.filesTotal, title: r.sampleTitle, problems: r.problems?.length ? r.problems : undefined });
  },
);

tool(
  "cde_auto_review_rule_delete",
  "Deletes an automatic review start rule (reviews it started stay). Project admins only.",
  { projectId: pid, ruleId: id("Rule id") },
  (a) => call("DELETE", `/projects/${a.projectId}/auto-review-rules/${a.ruleId}`),
  { write: true, destructive: true },
);
}
