/**
 * Whom a project administrator may pick in Project Settings → Members → Add Member
 * (GET /projects/:pid/member-candidates, docs/features/COMPANIES.md#people). The picker used to list
 * the whole user directory; on a shared server that showed other customers' people (#206).
 *
 * - system administrators: every active account
 * - project administrators: the scope set in Administration → Users ("auth.invitations"
 *   memberPickerScope): their own company (default), plus the members of the other projects they
 *   administer, or everyone
 * Anyone else is added by the exact e-mail address (POST /projects/:pid/members answers only
 * "added" or "no such user") or invited. People already on the project and disabled accounts are
 * left out. At most `limit` people come back; `truncated` says there are more (search narrows).
 */
import { and, asc, eq, ilike, inArray, notExists, or, type SQL } from "drizzle-orm";
import type { MemberCandidatesDto, MemberPickerScope } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { projectMembers, projects, users } from "../db/schema.js";
import type { AuthUser } from "../core/security/access.js";
import { getInvitationSettings } from "../auth/invitations.js";

export const MEMBER_CANDIDATES_MAX = 200;

/** `%`, `_` and `\` in a search are literal. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function memberPickerScopeFor(db: Db, user: AuthUser): Promise<MemberPickerScope> {
  return user.isAdmin ? "everyone" : (await getInvitationSettings(db)).memberPickerScope;
}

/** The caller must already be an administrator of the project (route). */
export async function memberCandidates(
  db: Db,
  user: AuthUser,
  projectId: string,
  opts: { q?: string; limit?: number } = {},
): Promise<MemberCandidatesDto> {
  const scope = await memberPickerScopeFor(db, user);
  const limit = Math.max(1, Math.min(opts.limit ?? MEMBER_CANDIDATES_MAX, MEMBER_CANDIDATES_MAX));
  const conds: SQL[] = [
    eq(users.disabled, false),
    notExists(
      db
        .select({ one: projectMembers.userId })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, users.id))),
    ),
  ];
  const q = opts.q?.trim().slice(0, 100);
  if (q) {
    const pattern = `%${likeEscape(q)}%`;
    conds.push(or(ilike(users.name, pattern), ilike(users.email, pattern))!);
  }
  if (scope !== "everyone") {
    const allowed: SQL[] = [];
    if (user.companyId) allowed.push(eq(users.companyId, user.companyId));
    if (scope === "projects") {
      const managed = await db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .innerJoin(projects, and(eq(projects.id, projectMembers.projectId), eq(projects.archived, false)))
        .where(and(eq(projectMembers.userId, user.id), eq(projectMembers.isProjectAdmin, true)));
      const tokenLimit = user.token?.projectIds;
      const ids = managed.map((r) => r.projectId).filter((id) => !tokenLimit || tokenLimit.includes(id));
      if (ids.length) {
        allowed.push(
          inArray(users.id, db.selectDistinct({ id: projectMembers.userId }).from(projectMembers).where(inArray(projectMembers.projectId, ids))),
        );
      }
    }
    if (!allowed.length) return { scope, candidates: [], truncated: false };
    conds.push(allowed.length === 1 ? allowed[0]! : or(...allowed)!);
  }
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, companyId: users.companyId })
    .from(users)
    .where(and(...conds))
    .orderBy(asc(users.name), asc(users.email))
    .limit(limit + 1);
  return { scope, candidates: rows.slice(0, limit), truncated: rows.length > limit };
}
