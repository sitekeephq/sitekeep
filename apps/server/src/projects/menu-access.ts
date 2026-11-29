/**
 * Project menu and the module x permission level matrix (#207 P2; packages/shared core/menu-access.ts).
 *
 * - GET  /projects/:pid/menu-access: the stored settings (project administrators);
 * - PUT  /projects/:pid/menu-access: replaces them (project administrators, audited);
 * - enforceMenuAccess (onRequest hook): a member whose level for the entry of the requested API path is
 *   `none` gets 403 `menu_hidden`; `view` gets 403 `menu_read_only` on writes (reading POSTs pass).
 *   Project and system administrators are never restricted; non-members get the route's own 404.
 */
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { MENU_ALWAYS, MENU_OTHERS, menuKeyOfPath, menuLevel, type ProjectMenuSettings } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import type { Db } from "../db/index.js";
import { memberRoles, projectMembers, projectRoles, projects } from "../db/schema.js";
import { audit } from "../core/platform/audit.js";
import { HttpError, badRequest } from "../core/platform/http.js";
import { READ_ONLY_POSTS } from "../core/security/token-scope.js";
import { isUuid, projectAccess, requireProjectAdmin } from "../core/security/access.js";
import { msg } from "../i18n/index.js";

const PREFIX = "/api/v1/projects/:pid/";
const key = z.string().regex(/^[a-z0-9-]{1,60}$/);
const settingsSchema = z.object({
  hidden: z.array(key).max(100).default([]),
  shown: z.array(key).max(100).default([]),
  access: z
    .record(key, z.record(z.string().max(64), z.enum(["none", "view"])))
    .default({}),
});

/** Keys that carry rules (stored settings), used as module prefixes by menuKeyOfPath. */
function ruleKeys(menu: ProjectMenuSettings): string[] {
  return [...new Set([...(menu.hidden ?? []), ...Object.keys(menu.access ?? {})])];
}

function hasRules(menu: ProjectMenuSettings | undefined): menu is ProjectMenuSettings {
  return !!menu && ruleKeys(menu).length > 0;
}

export async function enforceMenuAccess(db: Db, req: FastifyRequest): Promise<void> {
  const route = req.routeOptions.url ?? "";
  if (!route.startsWith(PREFIX) || !req.user || req.user.isAdmin) return;
  const pid = (req.params as { pid?: unknown } | undefined)?.pid;
  if (typeof pid !== "string" || !isUuid(pid)) return;
  // The settings themselves stay reachable (only administrators change them).
  if (route === `${PREFIX}menu-access`) return;
  const [p] = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, pid));
  const menu = p?.settings?.menu;
  if (!hasRules(menu)) return;
  const entry = menuKeyOfPath(route.slice(PREFIX.length), ruleKeys(menu));
  if (!entry) return;
  const [member] = await db
    .select({ admin: projectMembers.isProjectAdmin })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, pid), eq(projectMembers.userId, req.user.id)));
  if (!member || member.admin) return;
  const roles = await db
    .select({ roleId: memberRoles.roleId })
    .from(memberRoles)
    .where(and(eq(memberRoles.projectId, pid), eq(memberRoles.userId, req.user.id)));
  const level = menuLevel(menu, entry, roles.map((r) => r.roleId), false);
  if (level === "none") throw new HttpError(403, "menu_hidden", msg("projects:errors.menuHidden"), { entry });
  const write = !["GET", "HEAD", "OPTIONS"].includes(req.method) && !(req.method === "POST" && READ_ONLY_POSTS.has(route));
  if (level === "view" && write) throw new HttpError(403, "menu_read_only", msg("projects:errors.menuReadOnly"), { entry });
}

export async function menuAccessRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.get<{ Params: { pid: string } }>("/projects/:pid/menu-access", async (req): Promise<Required<ProjectMenuSettings>> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const menu = a.project.settings?.menu ?? {};
    return { hidden: menu.hidden ?? [], shown: menu.shown ?? [], access: menu.access ?? {} };
  });

  api.put<{ Params: { pid: string } }>("/projects/:pid/menu-access", async (req): Promise<Required<ProjectMenuSettings>> => {
    const a = await projectAccess(db, req.params.pid, req.user!);
    requireProjectAdmin(a);
    const body = settingsSchema.parse(req.body);
    if (body.hidden.some((k) => MENU_ALWAYS.includes(k))) throw badRequest(msg("projects:errors.menuAlwaysOn"));
    // Role columns must be this project's roles (or "other members").
    const roles = await db.select({ id: projectRoles.id }).from(projectRoles).where(eq(projectRoles.projectId, a.project.id));
    const known = new Set([MENU_OTHERS, ...roles.map((r) => r.id)]);
    const access: Record<string, Record<string, "none" | "view">> = {};
    for (const [entry, rules] of Object.entries(body.access)) {
      if (MENU_ALWAYS.includes(entry)) throw badRequest(msg("projects:errors.menuAlwaysOn"));
      for (const r of Object.keys(rules)) if (!known.has(r)) throw badRequest(msg("projects:errors.menuUnknownRole"));
      if (Object.keys(rules).length) access[entry] = rules;
    }
    const menu: Required<ProjectMenuSettings> = { hidden: [...new Set(body.hidden)].sort(), shown: [...new Set(body.shown)].sort(), access };
    const settings = { ...(a.project.settings ?? {}), menu };
    await db.update(projects).set({ settings }).where(eq(projects.id, a.project.id));
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "project.menu_access_updated",
      details: { hidden: menu.hidden, shown: menu.shown, restricted: Object.keys(access).sort() },
    });
    return menu;
  });
}
