/**
 * Project menu and module access (#207 P2, Proje Ayarları → Modüller): a menu entry can be taken out of the
 * project's menu, and each project role (plus "other members") gets a level per menu module:
 * - `edit`: as today (the module's own and the folder permissions still apply) — the default;
 * - `view`: the module opens, but its API refuses changes;
 * - `none`: the entry is hidden and its API answers 403.
 * A member with several roles gets the most permissive level of them. Project administrators are never
 * restricted (they keep the settings and the API to turn things back on). The matrix only narrows access,
 * it never grants more than the existing permissions.
 */

export type MenuLevel = "none" | "view" | "edit";
export const MENU_LEVELS: readonly MenuLevel[] = ["none", "view", "edit"];
/** Key for members whose roles have no rule of their own (and members without a role). */
export const MENU_OTHERS = "*";

export interface ProjectMenuSettings {
  /** Menu entries (`to` of the nav item) taken out of the menu for everyone but project administrators. */
  hidden?: string[];
  /** Integration entries the project shows even when the integration is not set up for it. */
  shown?: string[];
  /** Per entry: role id (or MENU_OTHERS) → level; missing = `edit`. */
  access?: Record<string, Record<string, Exclude<MenuLevel, "edit">>>;
}

/** What the caller's project DTO carries: entries hidden for them and entries that are read-only for them. */
export interface ProjectMenuState {
  hidden: string[];
  readOnly: string[];
  /** Integration entries switched on explicitly (shown even when the integration is not set up). */
  shown: string[];
}

/**
 * Menu entries whose access can be restricted, with the API path prefixes under /projects/:pid/ the server
 * guards for them. Entries of Enterprise modules use their own menu path as the prefix (MENU_MODULE_PREFIX).
 * Bugün, Dokümanlar (folder permissions), Konumlar (used by every picker) and the settings are not restricted.
 */
export const MENU_ROUTE_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  works: ["works", "work-types", "work-automation"],
  sheets: ["sheets", "sheet-sets", "sheet-settings"],
  "delivery-plan": ["delivery-plan"],
  reviews: ["reviews"],
  viewer: ["model-markups", "viewer-views", "viewer-selection-sets"],
  coordination: ["model-sets", "ids-reports"],
  issues: ["issues", "bcf"],
  reports: ["reports"],
  spec: ["spec"],
  assets: ["assets"],
};

/** Menu entries that are never restricted nor hidden. */
export const MENU_ALWAYS: readonly string[] = ["today", "files", "locations", "deleted", "settings", "sistem-durumu"];

/** Menu entries of integrations: hidden while the integration is not set up for the project, unless shown. */
export const MENU_INTEGRATIONS: readonly string[] = ["forma-esitleme"];

function rank(level: MenuLevel): number {
  return level === "none" ? 0 : level === "view" ? 1 : 2;
}

/** The caller's level for one menu entry (project administrators: always `edit`). */
export function menuLevel(settings: ProjectMenuSettings | null | undefined, key: string, roleIds: readonly string[], isProjectAdmin: boolean): MenuLevel {
  if (isProjectAdmin || MENU_ALWAYS.includes(key)) return "edit";
  if (settings?.hidden?.includes(key)) return "none";
  const rules = settings?.access?.[key];
  if (!rules) return "edit";
  const others: MenuLevel = rules[MENU_OTHERS] ?? "edit";
  if (!roleIds.length) return others;
  let best: MenuLevel = "none";
  for (const r of roleIds) {
    const level: MenuLevel = rules[r] ?? others;
    if (rank(level) > rank(best)) best = level;
  }
  return best;
}

/** The entries hidden for and read-only to the caller, for the project DTO and the menu. */
export function menuState(settings: ProjectMenuSettings | null | undefined, roleIds: readonly string[], isProjectAdmin: boolean): ProjectMenuState {
  const keys = new Set([...(settings?.hidden ?? []), ...Object.keys(settings?.access ?? {})]);
  const hidden: string[] = [];
  const readOnly: string[] = [];
  for (const key of keys) {
    // Hidden entries stay out of the menu for project administrators too (they reach them from the settings).
    if (settings?.hidden?.includes(key) && !MENU_ALWAYS.includes(key)) {
      hidden.push(key);
      continue;
    }
    const level = menuLevel(settings, key, roleIds, isProjectAdmin);
    if (level === "none") hidden.push(key);
    else if (level === "view") readOnly.push(key);
  }
  return { hidden: hidden.sort(), readOnly: readOnly.sort(), shown: [...(settings?.shown ?? [])] };
}

/**
 * The menu entry an API path under /projects/:pid/ belongs to: a core prefix (MENU_ROUTE_PREFIXES) or, for
 * entries of Enterprise modules, the entry's own path (`moduleKeys`). Null when the path is not guarded.
 */
export function menuKeyOfPath(rest: string, moduleKeys: readonly string[] = []): string | null {
  const first = rest.split(/[/?]/, 1)[0] ?? "";
  for (const [key, prefixes] of Object.entries(MENU_ROUTE_PREFIXES)) if (prefixes.includes(first)) return key;
  if (moduleKeys.includes(first) && !MENU_ALWAYS.includes(first)) return first;
  return null;
}
