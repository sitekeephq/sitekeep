/**
 * Hesabım → profile card (#207 P3): GET /me/profile (who I am, my company, projects and roles, the sign-in
 * before this one) and PATCH /me/profile (job title and phone; kept in the user's prefs). Only the caller's own
 * data; archived projects are left out.
 */
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { shownRoleName, type MyProfileDto, type UserPrefs } from "@sitekeep/shared";
import { currentLanguage, intlLocale } from "../i18n/index.js";
import type { AppDeps } from "../app/deps.js";
import { audit } from "../core/platform/audit.js";
import { auditLog, companies, memberRoles, projectMembers, projectRoles, projects, users, userTwoFactor } from "../db/schema.js";

export async function profileRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.get("/me/profile", async (req): Promise<MyProfileDto> => {
    const me = req.user!;
    const [u] = await db.select().from(users).where(eq(users.id, me.id));
    const [company] = u?.companyId ? await db.select({ name: companies.name }).from(companies).where(eq(companies.id, u.companyId)) : [];
    const memberships = await db
      .select({ id: projects.id, code: projects.code, name: projects.name, archived: projects.archived, admin: projectMembers.isProjectAdmin, companyName: companies.name })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .leftJoin(companies, eq(companies.id, projectMembers.companyId))
      .where(eq(projectMembers.userId, me.id));
    const active = memberships.filter((m) => !m.archived);
    const roleRows = active.length
      ? await db
          .select({ projectId: memberRoles.projectId, name: projectRoles.name })
          .from(memberRoles)
          .innerJoin(projectRoles, eq(projectRoles.id, memberRoles.roleId))
          .where(and(eq(memberRoles.userId, me.id), inArray(memberRoles.projectId, active.map((m) => m.id))))
      : [];
    const logins = await db
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(and(eq(auditLog.userId, me.id), eq(auditLog.action, "auth.login")))
      .orderBy(desc(auditLog.at))
      .limit(2);
    const [tf] = await db
      .select({ id: userTwoFactor.userId })
      .from(userTwoFactor)
      .where(and(eq(userTwoFactor.userId, me.id), isNotNull(userTwoFactor.enabledAt)));
    const profile = (u?.prefs as UserPrefs | undefined)?.profile ?? {};
    return {
      id: me.id,
      name: u?.name ?? me.name,
      email: u?.email ?? me.email,
      companyName: company?.name ?? null,
      isAdmin: !!u?.isAdmin,
      title: profile.title ?? null,
      phone: profile.phone ?? null,
      lastLoginAt: (logins[1] ?? logins[0])?.at.toISOString() ?? null,
      twoFactor: !!tf,
      projects: active
        .map((m) => ({
          id: m.id,
          code: m.code,
          name: m.name,
          isProjectAdmin: m.admin,
          companyName: m.companyName ?? null,
          // The default roles in the reader's language (#289); names an admin wrote as written.
          roles: roleRows
            .filter((r) => r.projectId === m.id)
            .map((r) => shownRoleName(r.name, currentLanguage()))
            .sort((a, b) => a.localeCompare(b, intlLocale(currentLanguage()))),
        }))
        .sort((a, b) => a.code.localeCompare(b.code)),
    };
  });

  api.patch("/me/profile", async (req) => {
    const body = z
      .object({
        title: z.string().trim().max(120).optional(),
        phone: z
          .string()
          .trim()
          .max(40)
          .regex(/^[0-9+()\-./ ]*$/)
          .optional(),
      })
      .strict()
      .parse(req.body);
    const [u] = await db.select({ prefs: users.prefs }).from(users).where(eq(users.id, req.user!.id));
    const current = u?.prefs ?? {};
    const next = { ...(current.profile ?? {}) };
    if (body.title !== undefined) next.title = body.title || undefined;
    if (body.phone !== undefined) next.phone = body.phone || undefined;
    await db.update(users).set({ prefs: { ...current, profile: next } }).where(eq(users.id, req.user!.id));
    await audit(db, { userId: req.user!.id, action: "user.profile_updated", targetType: "user", targetId: req.user!.id, details: { title: body.title !== undefined, phone: body.phone !== undefined } });
    return { title: next.title ?? null, phone: next.phone ?? null };
  });
}
