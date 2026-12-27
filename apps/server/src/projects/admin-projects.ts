/**
 * Administration -> Projects (#207 P2): every project with its member count, archive / unarchive
 * (audited), copying a project's structure, and the company's project template library
 * (docs/features/PROJECT_TEMPLATES.md#company-library). System administrators only (copying a
 * project: also project creators, docs/features/PROJECT_CREATORS.md); the writes of
 * an archived project are refused by enforceProjectOpen (closeout/closed.ts).
 */
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  countTemplate,
  dimensionDtos,
  expandProjectTemplate,
  templatePartsOf,
  type ProjectTemplate,
  type TemplateSummaryDto,
} from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { audit } from "../core/platform/audit.js";
import { conflict, forbidden, notFound } from "../core/platform/http.js";
import { FolderTree, projectAccess, requireProjectAdmin } from "../core/security/access.js";
import type { Db } from "../db/index.js";
import {
  companies,
  companyProjectTemplates,
  memberRoles,
  projectMembers,
  projectRoles,
  projectSlots,
  projects,
  users,
} from "../db/schema.js";
import { msg, requestLanguage } from "../i18n/index.js";
import { publicBaseUrl } from "../oauth/config.js";
import { toProjectDto } from "./dto.js";
import { visibleCompanyIds } from "./companies.js";
import { requireProjectCreator } from "../core/security/system-roles.js";
import { assertProjectCodeFree, createProjectFromTemplate, exportProjectTemplate, parseProjectTemplate } from "./project-templates.js";

const LIBRARY_PREFIX = "lib:";
const likeEscape = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw forbidden(msg("projects:errors.adminOnly"));
}

/** Summary of a library template (same shape as the built-in ones; `id` is `lib:<uuid>`). */
export function librarySummary(row: typeof companyProjectTemplates.$inferSelect): TemplateSummaryDto {
  const t = row.template;
  const { folders } = expandProjectTemplate(t);
  return {
    id: `${LIBRARY_PREFIX}${row.id}`,
    name: row.name,
    description: row.description ?? "",
    ...(t.language ? { language: t.language } : {}),
    parts: templatePartsOf(t),
    builtIn: false,
    slots: t.slots,
    dimensions: dimensionDtos(t.dimensions ?? {}),
    counts: countTemplate(t, folders),
  };
}

/** The library templates as wizard summaries (appended to the built-in list). */
export async function librarySummaries(db: Db): Promise<TemplateSummaryDto[]> {
  const rows = await db.select().from(companyProjectTemplates).orderBy(asc(companyProjectTemplates.name));
  return rows.map(librarySummary);
}

/** A library template by its `lib:<uuid>` id, or null when the id is not a library id. */
export async function libraryTemplate(db: Db, id: string): Promise<{ row: typeof companyProjectTemplates.$inferSelect } | null> {
  if (!id.startsWith(LIBRARY_PREFIX)) return null;
  const uuid = id.slice(LIBRARY_PREFIX.length);
  if (!z.string().uuid().safeParse(uuid).success) throw notFound(msg("projects:entities.template"));
  const [row] = await db.select().from(companyProjectTemplates).where(eq(companyProjectTemplates.id, uuid));
  if (!row) throw notFound(msg("projects:entities.template"));
  return { row };
}

/**
 * A request body that names a library template (`templateId: "lib:<uuid>"`) carries the template
 * JSON instead, so preview, set-up dry run and create treat it like an uploaded template.
 */
export async function resolveLibraryTemplate<T>(db: Db, body: T): Promise<T> {
  const b = body as { templateId?: unknown; template?: unknown } | null;
  if (!b || typeof b !== "object" || typeof b.templateId !== "string" || !b.templateId.startsWith(LIBRARY_PREFIX)) return body;
  const found = await libraryTemplate(db, b.templateId);
  const { templateId: _drop, ...rest } = b;
  return { ...rest, template: found!.row.template } as T;
}

/** The mapping slot key -> company id of an exported template (slots with a company in the source project). */
async function slotCompaniesOf(db: Db, projectId: string, template: ProjectTemplate): Promise<Record<string, string>> {
  const rows = await db.select().from(projectSlots).where(eq(projectSlots.projectId, projectId));
  const out: Record<string, string> = {};
  for (const row of rows) if (row.companyId) out[row.key] = row.companyId;
  const missing = template.slots.filter((s) => !out[s.key]);
  if (missing.length) {
    const named = await db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.name, missing.map((s) => s.label)));
    for (const slot of missing) {
      const c = named.find((n) => n.name === slot.label);
      if (c) out[slot.key] = c.id;
    }
  }
  return out;
}

const createFields = {
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  language: z.string().trim().min(2).max(10).optional(),
};

export async function adminProjectRoutes(api: FastifyInstance, deps: ResolvedDeps) {
  const { db } = deps;

  /** All projects (active and archived) with the member count; `status` = active | archived | all. */
  api.get("/admin/projects", async (req) => {
    requireAdmin(req);
    const q = z
      .object({ q: z.string().trim().max(200).optional(), status: z.enum(["active", "archived", "all"]).default("active") })
      .parse(req.query);
    const conds = [];
    if (q.status !== "all") conds.push(eq(projects.archived, q.status === "archived"));
    if (q.q) {
      const like = `%${likeEscape(q.q)}%`;
      conds.push(or(ilike(projects.code, like), ilike(projects.name, like), ilike(projects.description, like)));
    }
    const rows = await db
      .select({ p: projects, creator: users.name })
      .from(projects)
      .leftJoin(users, eq(users.id, projects.createdBy))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(projects.archived), asc(projects.code));
    const counts = rows.length
      ? await db
          .select({ projectId: projectMembers.projectId, n: count() })
          .from(projectMembers)
          .where(inArray(projectMembers.projectId, rows.map((r) => r.p.id)))
          .groupBy(projectMembers.projectId)
      : [];
    const byProject = new Map(counts.map((c) => [c.projectId, Number(c.n)]));
    return rows.map(({ p, creator }) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      archived: p.archived,
      closedAt: p.closedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
      createdBy: creator ?? null,
      memberCount: byProject.get(p.id) ?? 0,
    }));
  });

  const setArchived = async (req: FastifyRequest<{ Params: { id: string } }>, archived: boolean) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const [project] = await db.select().from(projects).where(eq(projects.id, id));
    if (!project) throw notFound(msg("projects:entities.project"));
    if (project.archived === archived) return { id, archived };
    if (!archived) await assertProjectCodeFree(db, project.code, project.id);
    await db.update(projects).set({ archived }).where(eq(projects.id, id));
    await audit(db, {
      projectId: id,
      userId: req.user!.id,
      action: archived ? "project.archived" : "project.unarchived",
      targetType: "project",
      targetId: id,
      details: { code: project.code, name: project.name },
    });
    return { id, archived };
  };
  api.post<{ Params: { id: string } }>("/admin/projects/:id/archive", (req) => setArchived(req, true));
  api.post<{ Params: { id: string } }>("/admin/projects/:id/unarchive", (req) => setArchived(req, false));

  /**
   * New project from an existing one: the structure (folders, naming, roles, templates, settings),
   * optionally the members; no files or records. The caller may create projects (system
   * administrator or project creator) and must be a project administrator of the source (a system
   * administrator always is); the same checks as any template project apply.
   */
  api.post("/projects/from-project", async (req) => {
    requireProjectCreator(req);
    const body = z
      .object({ ...createFields, sourceProjectId: z.string().uuid(), includeMembers: z.boolean().default(false) })
      .parse(req.body);
    const lang = requestLanguage(req);
    const a = await projectAccess(db, body.sourceProjectId, req.user!);
    requireProjectAdmin(a);
    const template = await exportProjectTemplate(db, a.project.id, body.language ?? lang);
    const slotCompanies = await slotCompaniesOf(db, a.project.id, template);
    // A project creator takes along only the companies they may see (the name match may find others).
    const visible = await visibleCompanyIds(db, req.user!);
    if (visible) for (const [key, id] of Object.entries(slotCompanies)) if (!visible.has(id)) delete slotCompanies[key];
    let people: { email: string; name: string; slot: string | null; roles: string[]; projectAdmin: boolean }[] = [];
    if (body.includeMembers) {
      const members = await db
        .select({ userId: projectMembers.userId, companyId: projectMembers.companyId, admin: projectMembers.isProjectAdmin, email: users.email, name: users.name })
        .from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(and(eq(projectMembers.projectId, a.project.id), eq(users.disabled, false)));
      const roleRows = await db
        .select({ userId: memberRoles.userId, name: projectRoles.name })
        .from(memberRoles)
        .innerJoin(projectRoles, eq(projectRoles.id, memberRoles.roleId))
        .where(and(eq(memberRoles.projectId, a.project.id), eq(projectRoles.kind, "role")));
      const keyOfName = new Map((template.roles ?? []).map((r) => [r.name, r.key]));
      const slotOfCompany = new Map(Object.entries(slotCompanies).map(([key, companyId]) => [companyId, key]));
      people = members.map((m) => ({
        email: m.email,
        name: m.name,
        slot: m.companyId ? (slotOfCompany.get(m.companyId) ?? null) : null,
        roles: roleRows.filter((r) => r.userId === m.userId).flatMap((r) => (keyOfName.has(r.name) ? [keyOfName.get(r.name)!] : [])),
        projectAdmin: m.admin,
      }));
    }
    template.name = body.name;
    const r = await createProjectFromTemplate(
      db,
      req.user!,
      {
        code: body.code,
        name: body.name,
        description: body.description,
        language: body.language,
        template,
        slotCompanies,
        ...(people.length ? { people } : {}),
      },
      lang,
      { mailer: deps.mailer, baseUrl: publicBaseUrl(deps.oauth, req), deps },
    );
    await audit(db, {
      projectId: r.project.id,
      userId: req.user!.id,
      action: "project.copied",
      targetType: "project",
      targetId: r.project.id,
      details: { sourceProjectId: a.project.id, sourceCode: a.project.code, includeMembers: body.includeMembers, members: people.length },
    });
    return { ...toProjectDto(r.project, true), warnings: r.warnings, counts: r.counts, parts: r.parts, people: r.people, extensions: r.extensions };
  });

  // ---- Company project template library ------------------------------------------------------

  const libraryDto = (row: typeof companyProjectTemplates.$inferSelect, sourceCode: string | null, creator: string | null) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    sourceProjectId: row.sourceProjectId,
    sourceProjectCode: sourceCode,
    createdBy: creator,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    summary: librarySummary(row),
  });

  api.get("/admin/project-templates", async (req) => {
    requireAdmin(req);
    const rows = await db
      .select({ row: companyProjectTemplates, code: projects.code, creator: users.name })
      .from(companyProjectTemplates)
      .leftJoin(projects, eq(projects.id, companyProjectTemplates.sourceProjectId))
      .leftJoin(users, eq(users.id, companyProjectTemplates.createdBy))
      .orderBy(desc(companyProjectTemplates.createdAt));
    return rows.map((r) => libraryDto(r.row, r.code, r.creator));
  });

  const nameFree = async (name: string, selfId?: string) => {
    const [other] = await db
      .select({ id: companyProjectTemplates.id })
      .from(companyProjectTemplates)
      .where(sql`lower(${companyProjectTemplates.name}) = lower(${name})`);
    if (other && other.id !== selfId) throw conflict(msg("projects:errors.templateNameTaken", { name }));
  };

  /** Saves a project's structure (no files, records or people) as a library template. */
  api.post("/admin/project-templates", async (req) => {
    requireAdmin(req);
    const body = z
      .object({ sourceProjectId: z.string().uuid(), name: z.string().trim().min(1).max(200), description: z.string().trim().max(2000).optional() })
      .parse(req.body);
    const a = await projectAccess(db, body.sourceProjectId, req.user!);
    requireProjectAdmin(a);
    await nameFree(body.name);
    const exported = await exportProjectTemplate(db, a.project.id, requestLanguage(req));
    exported.name = body.name;
    if (body.description) exported.description = body.description;
    const template = parseProjectTemplate(exported);
    const [row] = await db
      .insert(companyProjectTemplates)
      .values({ name: body.name, description: body.description ?? null, template, sourceProjectId: a.project.id, createdBy: req.user!.id })
      .returning();
    await audit(db, {
      projectId: a.project.id,
      userId: req.user!.id,
      action: "project_template.created",
      targetType: "project_template",
      targetId: row!.id,
      details: { name: body.name, sourceProjectId: a.project.id },
    });
    return libraryDto(row!, a.project.code, req.user!.name);
  });

  api.patch<{ Params: { id: string } }>("/admin/project-templates/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().trim().max(2000).nullable().optional() })
      .parse(req.body);
    const [existing] = await db.select().from(companyProjectTemplates).where(eq(companyProjectTemplates.id, id));
    if (!existing) throw notFound(msg("projects:entities.template"));
    if (body.name) await nameFree(body.name, id);
    const [row] = await db
      .update(companyProjectTemplates)
      .set({ ...(body.name ? { name: body.name } : {}), ...(body.description !== undefined ? { description: body.description || null } : {}), updatedAt: new Date() })
      .where(eq(companyProjectTemplates.id, id))
      .returning();
    await audit(db, {
      userId: req.user!.id,
      action: "project_template.updated",
      targetType: "project_template",
      targetId: id,
      details: { name: body.name, description: body.description !== undefined },
    });
    return libraryDto(row!, null, null);
  });

  api.delete<{ Params: { id: string } }>("/admin/project-templates/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const [existing] = await db.select().from(companyProjectTemplates).where(eq(companyProjectTemplates.id, id));
    if (!existing) throw notFound(msg("projects:entities.template"));
    await db.delete(companyProjectTemplates).where(eq(companyProjectTemplates.id, id));
    await audit(db, {
      userId: req.user!.id,
      action: "project_template.deleted",
      targetType: "project_template",
      targetId: id,
      details: { name: existing.name },
    });
    return { ok: true };
  });
}
