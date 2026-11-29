/**
 * Proje Ayarları → Sorun Alanları (#207, after #223): project administrators define the custom issue
 * fields (name, type, list options, required, active, order) here instead of only through a
 * template. Values stay on the issues by field name: a field is deactivated rather than removed
 * while issues still hold a value for it.
 */
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { TEMPLATE_ISSUE_FIELD_TYPES, foldTr, type TemplateIssueField } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { projectAccess, requireProjectAdmin } from "../../core/security/access.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest } from "../../core/platform/http.js";
import { issues, projects } from "../../db/schema.js";
import { msg } from "../../i18n/index.js";

const fieldSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(TEMPLATE_ISSUE_FIELD_TYPES),
  options: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  required: z.boolean().optional(),
  active: z.boolean().optional(),
});

const bodySchema = z.object({ fields: z.array(fieldSchema).max(50) });

/** Normalised field list: options only for lists (unique, non-empty), flags only when set. */
export function normaliseIssueFields(input: z.infer<typeof fieldSchema>[]): TemplateIssueField[] {
  const seen = new Set<string>();
  return input.map((f) => {
    const key = foldTr(f.name);
    if (seen.has(key)) throw badRequest(msg("coordination:errors.customFieldDuplicate", { name: f.name }));
    seen.add(key);
    const out: TemplateIssueField = { name: f.name, type: f.type };
    if (f.type === "list") {
      const options = [...new Set((f.options ?? []).map((o) => o.trim()).filter(Boolean))];
      if (!options.length) throw badRequest(msg("coordination:errors.customFieldOptions", { name: f.name }));
      out.options = options;
    }
    if (f.required && f.type !== "checkbox") out.required = true;
    if (f.active === false) out.active = false;
    return out;
  });
}

/** Number of issues of the project that hold a value for each field name. */
async function valueCounts(db: AppDeps["db"], projectId: string, names: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const name of names) {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(issues)
      .where(and(eq(issues.projectId, projectId), sql`${issues.customFields} ? ${name}`, sql`${issues.customFields} ->> ${name} IS NOT NULL`));
    out.set(name, row?.n ?? 0);
  }
  return out;
}

export async function issueFieldRoutes(api: FastifyInstance, { db }: AppDeps) {
  /** The fields, in order, with how many issues hold a value (the editor shows it; anyone in the project may read). */
  api.get<{ Params: { pid: string } }>("/projects/:pid/issue-fields", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const fields = a.project.settings?.issueFields ?? [];
    const counts = await valueCounts(
      db,
      a.project.id,
      fields.map((f) => f.name),
    );
    return { fields: fields.map((f) => ({ ...f, used: counts.get(f.name) ?? 0 })) };
  });

  /**
   * Replaces the list (project administrators only). A field that issues still hold values for cannot
   * be removed or change type (deactivate it instead); a list keeps every option still in use.
   */
  api.put<{ Params: { pid: string } }>("/projects/:pid/issue-fields", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const fields = normaliseIssueFields(bodySchema.parse(req.body).fields);
    const before = a.project.settings?.issueFields ?? [];
    const counts = await valueCounts(
      db,
      a.project.id,
      before.map((f) => f.name),
    );
    for (const old of before) {
      if (!counts.get(old.name)) continue;
      const now = fields.find((f) => f.name === old.name);
      if (!now) throw badRequest(msg("coordination:errors.customFieldInUse", { name: old.name }));
      if (now.type !== old.type) throw badRequest(msg("coordination:errors.customFieldTypeInUse", { name: old.name }));
      if (old.type === "list") {
        const [row] = await db
          .select({ values: sql<string[]>`coalesce(array_agg(distinct ${issues.customFields} ->> ${old.name}), '{}')` })
          .from(issues)
          .where(and(eq(issues.projectId, a.project.id), sql`${issues.customFields} ->> ${old.name} IS NOT NULL`));
        const missing = (row?.values ?? []).filter((v) => !now.options?.includes(v));
        if (missing.length) throw badRequest(msg("coordination:errors.customFieldOptionInUse", { name: old.name, option: missing[0]! }));
      }
    }
    await db
      .update(projects)
      .set({ settings: { ...(a.project.settings ?? {}), issueFields: fields } })
      .where(eq(projects.id, a.project.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "project.issue_fields_updated",
      targetType: "project",
      targetId: a.project.id,
      details: { fields: fields.map((f) => f.name), before: before.map((f) => f.name) },
    });
    const after = await valueCounts(
      db,
      a.project.id,
      fields.map((f) => f.name),
    );
    return { fields: fields.map((f) => ({ ...f, used: after.get(f.name) ?? 0 })) };
  });
}
