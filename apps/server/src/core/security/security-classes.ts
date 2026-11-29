/**
 * Security classes of a project (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md): loading the
 * list and the checks the routes share. The class maths (inheritance, rules per principal) lives in
 * FolderTree (access.ts) so every folder permission check already follows `hideFromOthers`.
 */
import { and, asc, eq } from "drizzle-orm";
import {
  DEFAULT_SECURITY_CLASSES,
  isSecurityDowngrade,
  shownSecurityClassName,
  sortSecurityClasses,
  type Principal,
  type SecurityClass,
} from "@sitekeep/shared";
import type { Db } from "../../db/index.js";
import { memberRoles, projectMembers, projectRoles, projectSecurityClasses, users } from "../../db/schema.js";
import { audit } from "../platform/audit.js";
import { badRequest, forbidden } from "../platform/http.js";
import { currentLanguage, msg, render } from "../../i18n/index.js";
import type { ClassifiedFile, FolderTree, ProjectAccess } from "./access.js";

type Row = typeof projectSecurityClasses.$inferSelect;

export function toSecurityClass(r: Row): SecurityClass {
  return {
    code: r.code,
    name: r.name,
    description: r.description ?? null,
    rank: r.rank,
    hideFromOthers: r.hideFromOthers,
    restrictDownload: r.restrictDownload,
    restrictShare: r.restrictShare,
    restrictOutbound: r.restrictOutbound,
    watermark: r.watermark,
    logAccess: r.logAccess,
    allowedRoleIds: r.allowedRoleIds ?? [],
  };
}

/** The project's list, least restricted first; the default list when the project has no rows. */
export async function loadSecurityClasses(db: Db, projectId: string): Promise<SecurityClass[]> {
  const rows = await db
    .select()
    .from(projectSecurityClasses)
    .where(eq(projectSecurityClasses.projectId, projectId))
    .orderBy(asc(projectSecurityClasses.rank));
  return rows.length ? rows.map(toSecurityClass) : sortSecurityClasses(DEFAULT_SECURITY_CLASSES.map((c) => ({ ...c, allowedRoleIds: [] })));
}

// ---- Checks shared by the routes ------------------------------------------------------------------

/** The class code exists in the project's list (400 otherwise). */
export function requireClassCode(tree: FolderTree, code: string): void {
  if (!tree.classes.some((c) => c.code === code)) throw badRequest(msg("documents:securityClass.unknownClass", { code }));
}

/**
 * A change of an item's effective class from `from` to `to`: raising is open to whoever may edit the
 * item (checked by the caller), lowering only to project administrators (#279).
 */
export function requireClassChangeAllowed(tree: FolderTree, access: ProjectAccess, from: string, to: string): void {
  if (access.isProjectAdmin || from === to) return;
  if (isSecurityDowngrade(tree.classes, from, to)) throw forbidden(msg("documents:securityClass.lowerNeedsAdmin"));
  // A class that hides from others (Hassas) takes the item away from everyone outside its roles, the
  // person setting it included: only project administrators set it (demo safety, #279 review).
  const target = tree.securityClass(to);
  if (target.hideFromOthers) throw forbidden(msg("documents:securityClass.hidingNeedsAdmin", { name: shownSecurityClassName(target, currentLanguage()) }));
}

/**
 * True when the request comes through an outside connection: a personal API token (the MCP server,
 * scripts) or an OAuth client (OpenCDE). Browser sessions and internal calls are not.
 */
export function viaOutsideConnection(access: Pick<ProjectAccess, "user">): boolean {
  const kind = access.user.token?.kind;
  return kind === "api" || kind === "oauth";
}

/**
 * Refuses (403) what the file's class holds the caller back from. `restrictOutbound` also applies to
 * every request through an outside connection (API token, OAuth) when content is asked for.
 */
export function requireClassAllows(tree: FolderTree, access: ProjectAccess, file: ClassifiedFile, rule: "restrictDownload" | "restrictShare" | "restrictOutbound"): void {
  const cls = tree.fileClass(file);
  const name = shownSecurityClassName(cls, currentLanguage());
  if (rule !== "restrictOutbound" && tree.fileRestricted(access.principal, file, rule))
    throw forbidden(msg(rule === "restrictShare" ? "documents:securityClass.shareDenied" : "documents:securityClass.downloadDenied", { name }));
  if ((rule === "restrictOutbound" || viaOutsideConnection(access)) && tree.fileRestricted(access.principal, file, "restrictOutbound"))
    throw forbidden(msg("documents:securityClass.outboundDenied", { name }));
}

/** Non-throwing form of requireClassAllows for `canDownload` flags. */
export function classAllows(tree: FolderTree, access: ProjectAccess, file: ClassifiedFile, rule: "restrictDownload" | "restrictShare" | "restrictOutbound"): boolean {
  try {
    requireClassAllows(tree, access, file, rule);
    return true;
  } catch {
    return false;
  }
}

/** The kinds of access written for a class with `logAccess` (audit action `file.class_access`). */
export type ClassAccessKind = "metadata" | "preview" | "pdf" | "media" | "model" | "content" | "download" | "share" | "zip" | "copy";

/**
 * ISO 19650-5 (#279): every access to a file whose class logs access is written to the activity log,
 * without the 15-minute merging of `file.viewed`. Never fails the request.
 */
export async function logClassAccess(
  db: Db,
  tree: FolderTree,
  access: Pick<ProjectAccess, "project" | "user">,
  file: ClassifiedFile & { id: string; name: string },
  kind: ClassAccessKind,
  details: Record<string, unknown> = {},
): Promise<void> {
  const cls = tree.fileClass(file);
  if (!cls.logAccess) return;
  try {
    await audit(db, {
      projectId: access.project.id,
      userId: access.user.id,
      action: "file.class_access",
      targetType: "file",
      targetId: file.id,
      details: { name: file.name, securityClass: cls.code, kind, via: access.user.token?.kind ?? "session", ...details },
    });
  } catch (err) {
    console.warn("audit: file.class_access not recorded", err);
  }
}

/** The watermark line of a class with `watermark` (null otherwise): class · person · time (UTC). */
export function watermarkText(tree: FolderTree, access: Pick<ProjectAccess, "user">, file: ClassifiedFile, at = new Date()): string | null {
  const cls = tree.fileClass(file);
  if (!cls.watermark) return null;
  const lang = currentLanguage();
  return render(lang, msg("documents:securityClass.watermark", {
    class: shownSecurityClassName(cls, lang),
    name: `${access.user.name} <${access.user.email}>`,
    at: at.toISOString().slice(0, 16).replace("T", " ") + " UTC",
  }));
}

/**
 * The principal of a project member by id (no request): roles, company, administrator. For checks
 * made for someone other than the caller, such as the creator of a public share link.
 */
export async function memberPrincipal(db: Db, projectId: string, userId: string): Promise<Principal | null> {
  const [member] = await db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  const [user] = await db.select({ isAdmin: users.isAdmin, companyId: users.companyId }).from(users).where(eq(users.id, userId));
  if (!user || (!member && !user.isAdmin)) return null;
  const roleRows = member
    ? await db
        .select({ roleId: memberRoles.roleId, kind: projectRoles.kind })
        .from(memberRoles)
        .innerJoin(projectRoles, eq(projectRoles.id, memberRoles.roleId))
        .where(and(eq(memberRoles.projectId, projectId), eq(memberRoles.userId, userId)))
    : [];
  return {
    userId,
    companyId: member?.companyId ?? user.companyId,
    roleIds: roleRows.map((r) => r.roleId),
    teamIds: roleRows.filter((r) => r.kind === "task_team").map((r) => r.roleId),
    projectAdmin: user.isAdmin || !!member?.isProjectAdmin,
  };
}

/**
 * Why AI may not read this file's content (#279: a class closed to outside connections), or null.
 * AI features fall back to their rule-based result with this text instead of calling a model.
 */
export function aiBlockedText(v: { tree: FolderTree; a: ProjectAccess; file: ClassifiedFile }, lang: string = currentLanguage()): string | null {
  if (!v.tree.fileRestricted(v.a.principal, v.file, "restrictOutbound")) return null;
  return render(lang, msg("documents:securityClass.outboundDenied", { name: shownSecurityClassName(v.tree.fileClass(v.file), lang) }));
}
