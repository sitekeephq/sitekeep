/**
 * Location of a BCF topic from its labels and stage (#206): other tools carry the place of an issue
 * as a label ("Liman İstasyonu"), BCF has no location field. A label matches a node of the project's
 * location tree by name, code or full path, compared after Turkish case folding and whitespace
 * clean-up. The result is set only when it is unambiguous:
 *
 * - every label that matches something must agree: the chosen node is one of its matches or below one;
 * - of the nodes that satisfy every matching label, exactly one is deepest
 *   ("Liman İstasyonu" + "Peron" picks the platform of that station; "Peron" alone, when several
 *   stations have one, picks nothing);
 * - two labels naming unrelated places pick nothing.
 *
 * Labels stay on the issue as they were.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { foldTr, locationPath } from "@sitekeep/shared";
import { audit } from "../core/platform/audit.js";
import type { Db } from "../db/index.js";
import { issues, locationLinks, locations } from "../db/schema.js";

export interface LocationNode {
  id: string;
  parentId: string | null;
  name: string;
  code: string | null;
}

/** Folded, single-spaced, without surrounding punctuation. */
export function normLocationText(s: string): string {
  return foldTr(s)
    .replace(/[\s ]+/g, " ")
    .replace(/\s*([/>»|])\s*/g, "/")
    .replace(/^[\s"'“”‘’.,;:()[\]-]+|[\s"'“”‘’.,;:()[\]-]+$/g, "")
    .trim();
}

/** "Hat 1 / Liman İstasyonu": names only, root first. */
function namePath(byId: ReadonlyMap<string, LocationNode>, id: string): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (let cur = byId.get(id); cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    parts.unshift(cur.name);
  }
  return parts.join(" / ");
}

export class LocationMatcher {
  private readonly byKey = new Map<string, Set<string>>();
  private readonly parent = new Map<string, string | null>();

  constructor(nodes: readonly LocationNode[]) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const add = (key: string, id: string) => {
      const k = normLocationText(key);
      if (!k) return;
      const set = this.byKey.get(k) ?? new Set<string>();
      set.add(id);
      this.byKey.set(k, set);
    };
    for (const n of nodes) {
      this.parent.set(n.id, n.parentId && byId.has(n.parentId) ? n.parentId : null);
      add(n.name, n.id);
      if (n.code) {
        add(n.code, n.id);
        add(`${n.code} ${n.name}`, n.id);
      }
      if (n.parentId) {
        add(locationPath(byId, n.id), n.id);
        add(namePath(byId, n.id), n.id);
      }
    }
  }

  get empty(): boolean {
    return this.byKey.size === 0;
  }

  /** The node itself and its ancestors. */
  private chain(id: string): Set<string> {
    const out = new Set<string>();
    for (let cur: string | null | undefined = id; cur && !out.has(cur); cur = this.parent.get(cur)) out.add(cur);
    return out;
  }

  /** The one location the texts point at, or null when none or more than one fits. */
  match(texts: readonly (string | null | undefined)[]): string | null {
    const sets: Set<string>[] = [];
    for (const t of texts) {
      if (!t) continue;
      const hit = this.byKey.get(normLocationText(t));
      if (hit?.size) sets.push(hit);
    }
    if (!sets.length) return null;
    const union = new Set(sets.flatMap((s) => [...s]));
    const fits = [...union].filter((x) => {
      const chain = this.chain(x);
      return sets.every((s) => [...s].some((id) => chain.has(id)));
    });
    // Keep the deepest: drop a node that is an ancestor of another fitting node.
    const deepest = fits.filter((x) => !fits.some((y) => y !== x && this.chain(y).has(x)));
    return deepest.length === 1 ? deepest[0]! : null;
  }
}

export async function locationMatcher(db: Db, projectId: string): Promise<LocationMatcher> {
  const rows = await db
    .select({ id: locations.id, parentId: locations.parentId, name: locations.name, code: locations.code })
    .from(locations)
    .where(eq(locations.projectId, projectId));
  return new LocationMatcher(rows);
}

/** Texts of an issue that may name its place: labels and stage. */
export const locationTexts = (i: { labels?: readonly string[] | null; stage?: string | null }): string[] => [
  ...(i.labels ?? []),
  ...(i.stage ? [i.stage] : []),
];

export interface BcfLocationUpgradeChange {
  projectId: string;
  issueId: string;
  number: number;
  locationId: string;
  labels: string[];
}

/**
 * Startup upgrade (#206): issues imported from BCF before the import set the location get the
 * location their labels name. Only issues without a location, only unambiguous matches; links an
 * admin set or removed later are never touched again because a linked issue is skipped and an
 * unmatched one stays unmatched. Idempotent. Returns what it changed.
 */
export async function upgradeBcfIssueLocations(db: Db): Promise<BcfLocationUpgradeChange[]> {
  const candidates = await db
    .select({ id: issues.id, projectId: issues.projectId, number: issues.number, labels: issues.labels, stage: issues.stage })
    .from(issues)
    .where(
      and(
        sql`${issues.importedFrom}->>'source' = 'bcf'`,
        sql`not exists (select 1 from ${locationLinks} where ${locationLinks.kind} = 'issue' and ${locationLinks.targetId} = ${issues.id})`,
      ),
    );
  const withText = candidates.filter((c) => locationTexts(c).length);
  if (!withText.length) return [];
  const projectIds = [...new Set(withText.map((c) => c.projectId))];
  const nodes = await db
    .select({ id: locations.id, projectId: locations.projectId, parentId: locations.parentId, name: locations.name, code: locations.code })
    .from(locations)
    .where(inArray(locations.projectId, projectIds));
  const matchers = new Map<string, LocationMatcher>();
  for (const pid of projectIds) matchers.set(pid, new LocationMatcher(nodes.filter((n) => n.projectId === pid)));

  const changes: BcfLocationUpgradeChange[] = [];
  for (const c of withText) {
    const m = matchers.get(c.projectId)!;
    if (m.empty) continue;
    const locationId = m.match(locationTexts(c));
    if (!locationId) continue;
    const inserted = await db
      .insert(locationLinks)
      .values({ projectId: c.projectId, kind: "issue", targetId: c.id, locationId })
      .onConflictDoNothing()
      .returning({ id: locationLinks.id });
    if (!inserted.length) continue;
    changes.push({ projectId: c.projectId, issueId: c.id, number: c.number, locationId, labels: locationTexts(c) });
    await audit(db, {
      projectId: c.projectId,
      userId: null,
      action: "location.linked",
      targetType: "issue",
      targetId: c.id,
      details: { locationId, source: "bcf-labels-upgrade", labels: locationTexts(c) },
    });
  }
  return changes;
}
