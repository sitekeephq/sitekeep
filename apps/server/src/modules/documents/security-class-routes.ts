/**
 * The project's security class list (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md):
 *   GET /projects/:pid/security-classes   every member (names shown in the reader's language)
 *   PUT /projects/:pid/security-classes   project administrators: the whole list replaced
 * A class still used by a folder or file cannot be removed; every save is written to the
 * activity log as `project.security_classes_updated` with the list before and after.
 */
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SECURITY_CLASS_CODE_RE, securityClassListErrors, shownSecurityClassName, sortSecurityClasses, type SecurityClass } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { projectAccess, requireProjectAdmin } from "../../core/security/access.js";
import { loadSecurityClasses } from "../../core/security/security-classes.js";
import { audit } from "../../core/platform/audit.js";
import { badRequest, conflict } from "../../core/platform/http.js";
import { files, folders, projectRoles, projectSecurityClasses } from "../../db/schema.js";
import { msg, requestLanguage } from "../../i18n/index.js";

const classSchema = z.object({
  code: z.string().trim().regex(SECURITY_CLASS_CODE_RE),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).nullable().optional(),
  rank: z.number().int().min(0).max(1000),
  hideFromOthers: z.boolean().default(false),
  restrictDownload: z.boolean().default(false),
  restrictShare: z.boolean().default(false),
  restrictOutbound: z.boolean().default(false),
  watermark: z.boolean().default(false),
  logAccess: z.boolean().default(false),
  allowedRoleIds: z.array(z.string().uuid()).max(100).default([]),
});

export async function securityClassRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.get<{ Params: { pid: string } }>("/projects/:pid/security-classes", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    const lang = requestLanguage(req);
    const list = await loadSecurityClasses(db, a.project.id);
    // Members see the names and rules; which roles pass is for administrators.
    return list.map((c) => ({ ...c, name: shownSecurityClassName(c, lang), allowedRoleIds: a.isProjectAdmin ? c.allowedRoleIds : [] }));
  });

  api.put<{ Params: { pid: string } }>("/projects/:pid/security-classes", async (req) => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const body = z.object({ classes: z.array(classSchema).min(1).max(20) }).parse(req.body);
    const list: SecurityClass[] = sortSecurityClasses(body.classes.map((c) => ({ ...c, description: c.description || null, allowedRoleIds: [...new Set(c.allowedRoleIds)] })));
    const errors = securityClassListErrors(list);
    if (errors.length) throw badRequest(msg("documents:securityClass.listInvalid", { errors: errors.join(", ") }));

    const roleIds = [...new Set(list.flatMap((c) => c.allowedRoleIds))];
    if (roleIds.length) {
      const known = await db
        .select({ id: projectRoles.id })
        .from(projectRoles)
        .where(and(eq(projectRoles.projectId, a.project.id), inArray(projectRoles.id, roleIds)));
      if (known.length !== roleIds.length) throw badRequest(msg("documents:securityClass.unknownRole"));
    }

    const before = await loadSecurityClasses(db, a.project.id);
    const removed = before.map((c) => c.code).filter((code) => !list.some((c) => c.code === code));
    for (const code of removed) {
      const [f] = await db
        .select({ n: count() })
        .from(folders)
        .where(and(eq(folders.projectId, a.project.id), eq(folders.securityClass, code), isNull(folders.deletedAt)));
      const [d] = await db
        .select({ n: count() })
        .from(files)
        .where(and(eq(files.projectId, a.project.id), eq(files.securityClass, code), isNull(files.deletedAt)));
      const used = Number(f?.n ?? 0) + Number(d?.n ?? 0);
      if (used) throw conflict(msg("documents:securityClass.classInUse", { code, count: used }));
    }

    await db.transaction(async (tx) => {
      await tx.delete(projectSecurityClasses).where(eq(projectSecurityClasses.projectId, a.project.id));
      await tx.insert(projectSecurityClasses).values(
        list.map((c) => ({
          projectId: a.project.id,
          code: c.code,
          name: c.name,
          description: c.description ?? null,
          rank: c.rank,
          hideFromOthers: c.hideFromOthers,
          restrictDownload: c.restrictDownload,
          restrictShare: c.restrictShare,
          restrictOutbound: c.restrictOutbound,
          watermark: c.watermark,
          logAccess: c.logAccess,
          allowedRoleIds: c.allowedRoleIds,
          updatedBy: a.user.id,
        })),
      );
    });
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "project.security_classes_updated",
      targetType: "project",
      targetId: a.project.id,
      details: { before, after: list },
    });
    return loadSecurityClasses(db, a.project.id);
  });
}
