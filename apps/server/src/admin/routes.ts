import { and, asc, eq, inArray, isNotNull, max, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { companyCodeProblem, normalizeCompanyCode, normalizeGoogleDomain } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { audit } from "../core/platform/audit.js";
import { hashPassword, passwordProblem } from "../core/security/auth.js";
import { auditLog, companies, projectCompanies, projects, users, userTwoFactor } from "../db/schema.js";
import { projectAccess } from "../core/security/access.js";
import { linkProjectCompanies, listProjectCompanies, visibleCompanyIds, visibleUserIds } from "../projects/companies.js";
import { badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import { prefsForPassword, toUserDto } from "../auth/dto.js";
import { endSessions } from "../auth/sign-in-security.js";
import { canReadSecurityRecords } from "../core/security/system-roles.js";
import { getGoogleAuthSettings, putGoogleAuthSettings } from "../auth/google-settings.js";
import { adminSettingsRoutes } from "./settings.js";
import { offlineSettingsRoutes } from "../offline/settings.js";
import { adminStatus } from "./status.js";
import { clearFailedJobs, failedJobGroups, failedJobPage, retryFailedJobs } from "./failed-jobs.js";
import { capacityRoutes } from "./capacity/routes.js";
import { DEFAULT_LANGUAGE, msg, render } from "../i18n/index.js";
import { refreshSeats } from "../license/state.js";

function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw forbidden(msg("admin:errors.adminOnly"));
}

export async function adminRoutes(api: FastifyInstance, deps: AppDeps) {
  await adminSettingsRoutes(api, deps.db);
  await offlineSettingsRoutes(api, deps.db);
  const { db } = deps;

  api.get("/admin/status", async (req) => {
    requireAdmin(req);
    return adminStatus(deps);
  });

  capacityRoutes(api, deps, requireAdmin);

  // Failed background jobs (Administration -> System Status): grouped list, paged list, retry, clear.
  const selector = z.union([
    z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }),
    z.object({ kind: z.string().min(1).max(100), error: z.string().max(5000) }),
  ]);
  api.get("/admin/failed-jobs/groups", async (req) => {
    requireAdmin(req);
    return failedJobGroups(db);
  });
  api.get("/admin/failed-jobs", async (req) => {
    requireAdmin(req);
    const q = z
      .object({
        kind: z.string().max(100).optional(),
        error: z.string().max(5000).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(req.query);
    return failedJobPage(db, q);
  });
  api.post("/admin/failed-jobs/retry", async (req) => {
    requireAdmin(req);
    const sel = selector.parse(req.body);
    const { ids, ...result } = await retryFailedJobs(db, deps.jobs, sel);
    await audit(db, {
      userId: req.user!.id,
      action: "jobs.failed_retried",
      targetType: "job",
      details: { ...("kind" in sel ? { kind: sel.kind } : {}), queued: result.queued, skipped: result.skipped, jobIds: ids.slice(0, 50) },
    });
    return result;
  });
  api.post("/admin/failed-jobs/clear", async (req) => {
    requireAdmin(req);
    const sel = selector.parse(req.body);
    const { deleted, ids } = await clearFailedJobs(db, sel);
    await audit(db, {
      userId: req.user!.id,
      action: "jobs.failed_cleared",
      targetType: "job",
      details: { ...("kind" in sel ? { kind: sel.kind, error: sel.error.slice(0, 300) } : {}), deleted, jobIds: ids.slice(0, 50) },
    });
    return { deleted };
  });


  api.get("/admin/google-auth", async (req) => {
    requireAdmin(req);
    return getGoogleAuthSettings(db);
  });

  api.put("/admin/google-auth", async (req) => {
    requireAdmin(req);
    const body = z
      .object({
        domainAllowlistEnabled: z.boolean(),
        domains: z.array(z.string()).max(50),
      })
      .parse(req.body);
    const domains: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.domains) {
      const domain = normalizeGoogleDomain(raw);
      if (!domain) throw badRequest(msg("admin:errors.invalidDomain", { domain: raw.trim() || "—" }));
      if (seen.has(domain)) continue;
      seen.add(domain);
      domains.push(domain);
    }
    const next = await putGoogleAuthSettings(db, { domainAllowlistEnabled: body.domainAllowlistEnabled, domains }, req.user!.id);
    await audit(db, {
      userId: req.user!.id,
      action: "auth.google_settings",
      details: { domainAllowlistEnabled: next.domainAllowlistEnabled, domains: next.domains },
    });
    return next;
  });
  /**
   * The company registry as the caller may see it (docs/features/COMPANIES.md): system administrators
   * and auditors every company, with the projects each is on (`?projectId=` narrows to one project);
   * anyone else the companies on their projects and their own. Project pickers use
   * GET /projects/:pid/companies instead.
   */
  api.get<{ Querystring: { projectId?: string } }>("/companies", async (req) => {
    const user = req.user!;
    if (req.query.projectId) {
      const a = await projectAccess(db, req.query.projectId, user);
      return listProjectCompanies(db, a.project.id);
    }
    const visible = await visibleCompanyIds(db, user);
    if (visible) {
      if (!visible.size) return [];
      return db.select().from(companies).where(inArray(companies.id, [...visible])).orderBy(asc(companies.name));
    }
    const rows = await db.select().from(companies).orderBy(asc(companies.name));
    const links = await db
      .select({ companyId: projectCompanies.companyId, id: projects.id, code: projects.code, name: projects.name })
      .from(projectCompanies)
      .innerJoin(projects, and(eq(projects.id, projectCompanies.projectId), eq(projects.archived, false)))
      .orderBy(asc(projects.code));
    return rows.map((c) => ({ ...c, projects: links.filter((l) => l.companyId === c.id).map(({ id, code, name }) => ({ id, code, name })) }));
  });

  /** Optional short code: normalised (Turkish-aware, ASCII), 2–8 letters/digits, unique. */
  const codeField = z
    .string()
    .max(40)
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const code = normalizeCompanyCode(v);
      const problem = code ? companyCodeProblem(code, DEFAULT_LANGUAGE) : null;
      if (problem) ctx.addIssue({ code: "custom", message: problem });
      return code;
    });
  const checkCodeFree = async (code: string | null | undefined, selfId?: string) => {
    if (!code) return;
    const [other] = await db.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.code, code));
    if (other && other.id !== selfId) throw conflict(msg("admin:errors.codeInUse", { code, company: other.name }));
  };
  const checkNameFree = async (name: string | undefined, selfId?: string) => {
    if (!name) return;
    const [other] = await db.select({ id: companies.id }).from(companies).where(eq(companies.name, name));
    if (other && other.id !== selfId) throw conflict(msg("admin:errors.companyExists", { name }));
  };

  /** Optional contact data (recipient of official letters); empty → null. */
  const addressField = z.string().trim().max(1000).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));
  const emailField = z
    .union([z.literal(""), z.null(), z.string().trim().max(200).pipe(z.email(render(DEFAULT_LANGUAGE, msg("admin:errors.invalidEmail"))))])
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));

  api.post("/companies", async (req) => {
    requireAdmin(req);
    const body = z
      .object({
        name: z.string().trim().min(1).max(200),
        code: codeField,
        address: addressField,
        email: emailField,
        /** Put the new company on this project at once (project set-up, project settings). */
        projectId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const project = body.projectId ? (await projectAccess(db, body.projectId, req.user!)).project : null;
    await checkNameFree(body.name);
    await checkCodeFree(body.code);
    const [row] = await db
      .insert(companies)
      .values({ name: body.name, code: body.code ?? null, address: body.address ?? null, email: body.email ?? null })
      .returning();
    if (project) await linkProjectCompanies(db, project.id, [row!.id]);
    await audit(db, {
      userId: req.user!.id,
      ...(project ? { projectId: project.id } : {}),
      action: "company.created",
      targetType: "company",
      targetId: row!.id,
      details: { code: row!.code },
    });
    return row;
  });

  api.patch<{ Params: { id: string } }>("/companies/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({ name: z.string().trim().min(1).max(200).optional(), code: codeField, address: addressField, email: emailField })
      .parse(req.body);
    const [existing] = await db.select().from(companies).where(eq(companies.id, id));
    if (!existing) throw notFound(msg("admin:entities.company"));
    await checkNameFree(body.name, id);
    await checkCodeFree(body.code, id);
    const [row] = await db
      .update(companies)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.address !== undefined ? { address: body.address } : {}),
        ...(body.email !== undefined ? { email: body.email } : {}),
      })
      .where(eq(companies.id, id))
      .returning();
    await audit(db, {
      userId: req.user!.id,
      action: "company.updated",
      targetType: "company",
      targetId: id,
      details: { name: body.name, code: body.code, address: body.address !== undefined, email: body.email },
    });
    return row;
  });

  /**
   * The user directory (docs/features/COMPANIES.md#people): system administrators and auditors see
   * everyone; anyone else only the active people who share an active project with them (within an
   * API token's project limit), and themselves. Nobody gets password hashes.
   */
  api.get("/users", async (req) => {
    if (!canReadSecurityRecords(req.user)) {
      const ids = await visibleUserIds(db, req.user!);
      if (!ids.size) return [];
      const rows = await db.select().from(users).where(inArray(users.id, [...ids])).orderBy(asc(users.name));
      return rows.filter((u) => !u.disabled).map(toUserDto);
    }
    const rows = await db.select().from(users).orderBy(asc(users.name));
    // System administrators and auditors also see who has two-factor on (reset, docs/features/SIGN_IN_SECURITY.md).
    const withTwoFactor = new Set(
      (await db.select({ id: userTwoFactor.userId }).from(userTwoFactor).where(isNotNull(userTwoFactor.enabledAt))).map((r) => r.id),
    );
    // "Son giriş": the newest successful sign-in on the audit log (admins and auditors only).
    const logins = new Map(
      (await db.select({ id: auditLog.userId, at: max(auditLog.at) }).from(auditLog).where(eq(auditLog.action, "auth.login")).groupBy(auditLog.userId))
        .filter((r) => r.id && r.at)
        .map((r) => [r.id!, r.at!.toISOString()] as const),
    );
    return rows.map((u) => ({ ...toUserDto(u), twoFactor: withTwoFactor.has(u.id), lastLoginAt: logins.get(u.id) ?? null }));
  });

  api.post("/users", async (req) => {
    requireAdmin(req);
    const body = z
      .object({
        email: z.string().trim().toLowerCase().email(),
        name: z.string().trim().min(1),
        password: z.string(),
        companyId: z.string().uuid().nullable().optional(),
        isAdmin: z.boolean().optional(),
        isAuditor: z.boolean().optional(),
        /** May create projects (docs/features/PROJECT_CREATORS.md). */
        canCreateProjects: z.boolean().optional(),
        mustChangePassword: z.boolean().optional(),
      })
      .parse(req.body);
    const problem = passwordProblem(body.password, { email: body.email, name: body.name });
    if (problem) throw badRequest(problem);
    const prefs = prefsForPassword({}, body.password);
    if (body.mustChangePassword) prefs.mustChangePassword = true;
    const [row] = await db
      .insert(users)
      .values({
        email: body.email,
        name: body.name,
        passwordHash: await hashPassword(body.password),
        companyId: body.companyId ?? null,
        isAdmin: body.isAdmin ?? false,
        isAuditor: body.isAuditor ?? false,
        canCreateProjects: body.canCreateProjects ?? false,
        prefs,
      })
      .returning();
    // System roles and rights given at creation are on the record (security log, the "new administrator" alert).
    const rights = {
      ...(row!.isAdmin && { isAdmin: true }),
      ...(row!.isAuditor && { isAuditor: true }),
      ...(row!.canCreateProjects && { canCreateProjects: true }),
    };
    await audit(db, {
      userId: req.user!.id,
      action: "user.created",
      targetType: "user",
      targetId: row!.id,
      ...(Object.keys(rights).length && { details: rights }),
    });
    await refreshSeats(db);
    return toUserDto(row!);
  });

  api.patch<{ Params: { id: string } }>("/users/:id", async (req) => {
    requireAdmin(req);
    const body = z
      .object({
        name: z.string().trim().min(1).optional(),
        companyId: z.string().uuid().nullable().optional(),
        isAdmin: z.boolean().optional(),
        /** Read-only auditor (docs/features/SECURITY_LOG.md#auditor). */
        isAuditor: z.boolean().optional(),
        /** May create projects without being a system administrator (docs/features/PROJECT_CREATORS.md). */
        canCreateProjects: z.boolean().optional(),
        disabled: z.boolean().optional(),
        password: z.string().optional(),
      })
      .parse(req.body);
    if (req.params.id === req.user!.id && (body.isAdmin === false || body.disabled))
      throw badRequest(msg("admin:errors.selfLockout"));
    const patch: Partial<typeof users.$inferInsert> = {
      name: body.name,
      companyId: body.companyId,
      isAdmin: body.isAdmin,
      isAuditor: body.isAuditor,
      canCreateProjects: body.canCreateProjects,
      disabled: body.disabled,
      // Enabling an invited account by hand ends its invitation (the person signs in with the password set here).
      ...(body.disabled === false ? { pending: false } : {}),
    };
    if (body.password !== undefined) {
      const [existing] = await db.select({ prefs: users.prefs, email: users.email, name: users.name }).from(users).where(eq(users.id, req.params.id));
      const problem = passwordProblem(body.password, { email: existing?.email, name: body.name ?? existing?.name });
      if (problem) throw badRequest(problem);
      patch.passwordHash = await hashPassword(body.password);
      patch.prefs = prefsForPassword(existing?.prefs, body.password);
    }
    const [row] = await db.update(users).set(patch).where(eq(users.id, req.params.id)).returning();
    if (body.disabled !== undefined) await refreshSeats(db);
    if (!row) throw notFound(msg("admin:entities.user"));
    // Rights set here are the administrator's: a SAML sign-in without the admin group no longer takes them back.
    if (body.isAdmin !== undefined && row.prefs?.samlAdminGrant)
      await db.update(users).set({ prefs: sql`${users.prefs} - 'samlAdminGrant'` }).where(eq(users.id, row.id));
    // A new password ends the user's sessions (G-4); an administrator setting their own keeps this one.
    const sessionsEnded =
      body.password !== undefined ? await endSessions(db, row.id, row.id === req.user!.id ? (req.user!.token?.id ?? null) : null) : undefined;
    await audit(db, {
      userId: req.user!.id,
      action: "user.updated",
      targetType: "user",
      targetId: row.id,
      details: { ...body, password: body.password ? "***" : undefined, ...(sessionsEnded !== undefined && { sessionsEnded }) },
    });
    return toUserDto(row);
  });
}
