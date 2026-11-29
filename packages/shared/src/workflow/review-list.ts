/**
 * Review list filters (#207): search, "Assigned to me", status, template, current step, initiator,
 * due date and folder. One function for the web list and the API (`GET /projects/:pid/reviews?…`).
 */
import { foldTr } from "../kernel/attributes.js";
import type { ReviewSummaryDto, WorkflowStatus } from "./workflow.js";

export const REVIEW_DUE_FILTERS = ["overdue", "week", "none"] as const;
export type ReviewDueFilter = (typeof REVIEW_DUE_FILTERS)[number];

export interface ReviewListFilter {
  /** Free text: number, code, name, template, step, initiator, imported number. */
  q?: string | null;
  /** Only reviews whose current step is the caller's (own, company, team or delegated to them). */
  mine?: boolean;
  status?: WorkflowStatus | null;
  /** Template name (the running snapshot's name). */
  template?: string | null;
  /** Current step name (running reviews). */
  step?: string | null;
  /** User id of the one who started it. */
  initiator?: string | null;
  due?: ReviewDueFilter | null;
  /** Folder id: a review with a file from that folder. */
  folder?: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** The current step's due state of a review at `now`. */
export function reviewDueState(r: Pick<ReviewSummaryDto, "status" | "stepDueAt">, now = Date.now()): ReviewDueFilter | "later" {
  if (r.status !== "running" || !r.stepDueAt) return "none";
  const t = Date.parse(r.stepDueAt);
  if (t < now) return "overdue";
  return t - now <= 7 * DAY ? "week" : "later";
}

export function filterReviews<T extends ReviewSummaryDto>(list: readonly T[], f: ReviewListFilter, now = Date.now()): T[] {
  const words = foldTr(f.q?.trim() ?? "")
    .split(/\s+/)
    .filter(Boolean);
  return list.filter((r) => {
    if (f.mine && !r.myTurn) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.template && r.templateName !== f.template) return false;
    if (f.step && (r.status !== "running" || r.stepName !== f.step)) return false;
    if (f.initiator && r.startedBy !== f.initiator) return false;
    if (f.due && reviewDueState(r, now) !== f.due) return false;
    if (f.folder && !r.folders?.some((x) => x.id === f.folder)) return false;
    if (words.length) {
      const hay = foldTr(
        [r.code, `#${r.number}`, r.name, r.templateName, r.stepName, r.startedByName, r.external?.number, ...(r.folders ?? []).map((x) => x.path)]
          .filter(Boolean)
          .join(" "),
      );
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

/** Distinct filter options of a list: templates, current steps, initiators and folders, sorted by name. */
export function reviewFilterOptions(list: readonly ReviewSummaryDto[]): {
  templates: string[];
  steps: string[];
  initiators: { id: string; name: string }[];
  folders: { id: string; path: string }[];
} {
  const sort = (a: string, b: string) => a.localeCompare(b, "tr");
  const templates = [...new Set(list.map((r) => r.templateName))].sort(sort);
  const steps = [...new Set(list.filter((r) => r.status === "running" && r.stepName).map((r) => r.stepName!))].sort(sort);
  const people = new Map<string, string>();
  for (const r of list) if (!people.has(r.startedBy)) people.set(r.startedBy, r.startedByName ?? "?");
  const folders = new Map<string, string>();
  for (const r of list) for (const x of r.folders ?? []) folders.set(x.id, x.path);
  return {
    templates,
    steps,
    initiators: [...people].map(([id, name]) => ({ id, name })).sort((a, b) => sort(a.name, b.name)),
    folders: [...folders].map(([id, path]) => ({ id, path })).sort((a, b) => sort(a.path, b.path)),
  };
}
