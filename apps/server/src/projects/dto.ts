import type { projects } from "../db/schema.js";
import { menuState, type ProjectMenuState } from "@sitekeep/shared";
import { projectModules } from "./modules.js";

/**
 * `roleIds`: the caller's project roles; given (single-project reads), the DTO carries `menu` with the entries
 * hidden for or read-only to the caller (Proje Ayarları → Modüller, #207).
 */
export function toProjectDto(p: typeof projects.$inferSelect, isProjectAdmin: boolean, roleIds?: readonly string[]) {
  const menu: ProjectMenuState | undefined = roleIds ? menuState(p.settings?.menu, roleIds, isProjectAdmin) : undefined;
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    rootFolderId: p.rootFolderId!,
    createdAt: p.createdAt.toISOString(),
    isProjectAdmin,
    modules: projectModules(p),
    closedAt: p.closedAt?.toISOString() ?? null,
    ...(menu ? { menu } : {}),
    ...(p.settings?.issueTypes?.length ? { issueTypes: p.settings.issueTypes } : {}),
    ...(p.settings?.issueFields?.length ? { issueFields: p.settings.issueFields } : {}),
    ...(p.settings?.details && Object.keys(p.settings.details).length ? { details: p.settings.details } : {}),
  };
}
