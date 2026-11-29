/**
 * Issue list helpers (#207): bulk edit of several issues at once and the Excel / CSV export of
 * the list. Both follow the single-issue rules: whoever may edit an issue (its creator, its
 * assignee or a project administrator) may bulk-edit it; the others are skipped and reported.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { seededText } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { isUuid, projectAccess, userNames } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest } from "../../core/platform/http.js";
import { writeXlsx } from "../../core/formats/xlsx.js";
import { toCsv } from "../../docintel/export.js";
import { companies, issues, projectMembers } from "../../db/schema.js";
import { labelFor, msg, tReq, requestLanguage } from "../../i18n/index.js";
import { requireProjectCompanies } from "../../projects/companies.js";

const bulkBody = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  patch: z
    .object({
      status: z.enum(["open", "in_progress", "in_review", "closed"]).optional(),
      priority: z.enum(["low", "normal", "high", "critical"]).optional(),
      assigneeUserId: z.string().uuid().nullable().optional(),
      assigneeCompanyId: z.string().uuid().nullable().optional(),
      dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
    })
    .refine((p) => Object.values(p).some((v) => v !== undefined), { message: "empty" }),
});

type IssueRow = typeof issues.$inferSelect;

/** dd.mm.yyyy from an ISO date (the interface format). */
function dmy(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
}

/** The firm whose turn it is: the assigned firm, else the assignee's firm; nobody once closed. */
export function nextPartyCompanyId(i: Pick<IssueRow, "status" | "assigneeCompanyId" | "assigneeUserId">, memberCompany: Map<string, string | null>): string | null {
  if (i.status === "closed") return null;
  return i.assigneeCompanyId ?? (i.assigneeUserId ? memberCompany.get(i.assigneeUserId) ?? null : null);
}

export type IssueListFilter = { q?: string; party?: string; responsible?: string };

/**
 * The list page's search and party filters (the same rules the web list applies on screen), so
 * the export of a filtered list matches what is shown. Pure over the rows already scoped to the
 * project (and status), so it never widens what a caller may see.
 */
export function filterIssueRows(
  rows: IssueRow[],
  f: IssueListFilter,
  ctx: { memberCompany: Map<string, string | null>; compName: Map<string, string>; names: Map<string, string> },
): IssueRow[] {
  const needle = (f.q ?? "").trim().toLocaleLowerCase();
  if (!needle && !f.party && !f.responsible) return rows;
  return rows.filter((i) => {
    const next = nextPartyCompanyId(i, ctx.memberCompany);
    if (f.party && next !== f.party) return false;
    if (f.responsible && i.assigneeUserId !== f.responsible) return false;
    if (!needle) return true;
    const responsible = i.assigneeUserId
      ? (ctx.names.get(i.assigneeUserId) ?? "")
      : i.assigneeCompanyId
        ? (ctx.compName.get(i.assigneeCompanyId) ?? "")
        : (i.importedFrom?.assignedTo ?? "");
    const hay = [`#${i.number}`, String(i.number), i.title, i.type ?? "", i.description ?? "", next ? (ctx.compName.get(next) ?? "") : "", responsible];
    return hay.some((h) => h.toLocaleLowerCase().includes(needle));
  });
}

export async function issueListRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.post<{ Params: { pid: string } }>("/projects/:pid/issues/bulk", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const { ids, patch } = bulkBody.parse(req.body);
    if (patch.assigneeUserId) {
      const [m] = await db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, a.project.id), eq(projectMembers.userId, patch.assigneeUserId)));
      if (!m) throw badRequest(msg("coordination:errors.assigneeNotMember"));
    }
    await requireProjectCompanies(db, a, [patch.assigneeCompanyId]);
    const rows = await db
      .select()
      .from(issues)
      .where(and(eq(issues.projectId, a.project.id), inArray(issues.id, ids.filter(isUuid))));
    const found = new Map(rows.map((r) => [r.id, r]));
    const updated: string[] = [];
    const skipped: { id: string; number?: number; reason: "not_found" | "no_permission" }[] = [];
    for (const id of ids) {
      const row = found.get(id);
      if (!row) {
        skipped.push({ id, reason: "not_found" });
        continue;
      }
      if (!(a.isProjectAdmin || row.createdBy === a.user.id || row.assigneeUserId === a.user.id)) {
        skipped.push({ id, number: row.number, reason: "no_permission" });
        continue;
      }
      await db
        .update(issues)
        .set({ ...patch, modifiedBy: a.user.id, updatedAt: new Date() })
        .where(eq(issues.id, row.id));
      await audit(db, {
        projectId: a.project.id,
        userId: a.user.id,
        action: "issue.updated",
        targetType: "issue",
        targetId: row.id,
        details: { number: row.number, bulk: true, ...patch },
      });
      updated.push(id);
    }
    return { updated, skipped };
  });

  /** The list as .xlsx or .csv: the rows matching the list's filters (status, q, party, responsible), optionally narrowed to picked ids. */
  api.get<{ Params: { pid: string }; Querystring: { format?: string; ids?: string; status?: string; q?: string; party?: string; responsible?: string } }>("/projects/:pid/issues/export", async (req, reply) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const format = req.query.format ?? "xlsx";
    if (format !== "xlsx" && format !== "csv") throw badRequest(msg("coordination:errors.exportFormat"));
    const ids = req.query.ids ? req.query.ids.split(",").filter(isUuid).slice(0, 5000) : null;
    const status = req.query.status ? z.enum(["open", "in_progress", "in_review", "closed"]).parse(req.query.status) : undefined;
    const party = req.query.party ?? "";
    const responsible = req.query.responsible ?? "";
    if ((party && !isUuid(party)) || (responsible && !isUuid(responsible))) throw badRequest(msg("coordination:errors.exportFormat"));
    const scoped = await db
      .select()
      .from(issues)
      .where(and(eq(issues.projectId, a.project.id), status ? eq(issues.status, status) : undefined, ids ? inArray(issues.id, ids) : undefined))
      .orderBy(desc(issues.number));
    const members = await db.select().from(projectMembers).where(eq(projectMembers.projectId, a.project.id));
    const memberCompany = new Map(members.map((m) => [m.userId, m.companyId]));
    const comps = await db.select({ id: companies.id, name: companies.name }).from(companies);
    const compName = new Map(comps.map((c) => [c.id, c.name]));
    const names = await userNames(db, scoped.flatMap((r) => [r.createdBy, r.assigneeUserId]));
    const rows = filterIssueRows(scoped, { q: req.query.q, party: party || undefined, responsible: responsible || undefined }, { memberCompany, compName, names });
    const t = tReq(req);
    const lang = requestLanguage(req);
    const columns = [
      t("coordination:export.number"),
      t("coordination:export.title"),
      t("coordination:export.status"),
      t("coordination:export.priority"),
      t("coordination:export.type"),
      t("coordination:export.nextParty"),
      t("coordination:export.responsible"),
      t("coordination:export.createdBy"),
      t("coordination:export.dueDate"),
      t("coordination:export.updated"),
    ];
    const data = rows.map((r) => {
      const next = nextPartyCompanyId(r, memberCompany);
      const responsible = r.assigneeUserId
        ? (names.get(r.assigneeUserId) ?? "")
        : r.assigneeCompanyId
          ? (compName.get(r.assigneeCompanyId) ?? "")
          : (r.importedFrom?.assignedTo ?? "");
      return [
        r.number,
        r.title,
        labelFor(lang, "issueStatus", r.status),
        labelFor(lang, "issuePriority", r.priority),
        r.type ? seededText(r.type, lang) : "",
        next ? (compName.get(next) ?? "") : "",
        responsible,
        names.get(r.createdBy) ?? "",
        dmy(r.dueDate),
        dmy(r.updatedAt.toISOString()),
      ];
    });
    const base = `${a.project.code}-${t("coordination:export.fileName")}`.replace(/[\\/:*?"<>|]/g, "_");
    const disposition = (name: string) =>
      `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "issue.exported",
      targetType: "project",
      targetId: a.project.id,
      details: { count: rows.length, format },
    });
    if (format === "csv") {
      reply.header("Content-Type", "text/csv; charset=utf-8");
      reply.header("Content-Disposition", disposition(`${base}.csv`));
      return reply.send(toCsv(columns, data));
    }
    const buf = await writeXlsx([{ name: t("coordination:export.sheetName"), columns: columns.map((title, i) => ({ title, width: [7, 44, 14, 12, 16, 24, 24, 20, 12, 12][i] })), rows: data }]);
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", disposition(`${base}.xlsx`));
    return reply.send(buf);
  });
}
