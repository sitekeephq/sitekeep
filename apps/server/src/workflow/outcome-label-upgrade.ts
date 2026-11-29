/**
 * Startup upgrade of the built-in Turkish label of the outcome `approved_with_comments` where it was
 * stored as data: "Notlu Onaylandı" → "Şartlı Onaylandı", "Notlu Onay" → "Şartlı Onay" (owner's
 * decision, 28.11.2026). Only exact earlier built-in values on an `approved_with_comments` outcome
 * are replaced; a label an admin typed, comments, notes, keys and English stay. Idempotent: a second
 * run changes nothing.
 *
 * Covered: decided work revisions, file review results, workflow answers / completion records,
 * work activity (answer label, decision line), and the outcome options of workflow templates and of
 * the template snapshot each running or finished workflow keeps. Built-in work type status labels
 * upgrade themselves on first use (works/work-core.ts ensureBuiltInTypes). Generated files (closeout
 * packages, PDF reports stored as file versions), audit log entries and sent notifications are
 * records of what was issued and are not rewritten.
 */
import { and, eq, or, sql } from "drizzle-orm";
import { OUTCOME_KIND_LABELS_TR, OUTCOME_LABELS_TR, type OutcomeOption, type WorkflowStep } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { reviewFiles, workEvents, workflowActions, workflowInstances, workflowTemplates, workRevisions } from "../db/schema.js";

const KIND = "approved_with_comments";

/** Earlier built-in label → current label. */
export const OUTCOME_LABEL_RENAMES: ReadonlyMap<string, string> = new Map([
  ["Notlu Onaylandı", OUTCOME_LABELS_TR.approved_with_comments], // i18n-ok: earlier stored default label, matched not shown
  ["Notlu onaylandı", OUTCOME_LABELS_TR.approved_with_comments], // i18n-ok: earlier stored default label, matched not shown
  ["Notlu Onay", OUTCOME_KIND_LABELS_TR.approved_with_comments], // i18n-ok: earlier stored default label, matched not shown
  ["Notlu onay", OUTCOME_KIND_LABELS_TR.approved_with_comments], // i18n-ok: earlier stored default label, matched not shown
]);

/** Steps with renamed `approved_with_comments` option labels, or null when nothing changes. */
export function renameStepOptionLabels(steps: readonly WorkflowStep[]): WorkflowStep[] | null {
  let changed = false;
  const out = steps.map((s) => {
    if (!s.outcomeOptions?.length) return s;
    let stepChanged = false;
    const options = s.outcomeOptions.map((o): OutcomeOption => {
      const to = o.kind === KIND ? OUTCOME_LABEL_RENAMES.get(o.label) : undefined;
      if (to === undefined) return o;
      stepChanged = true;
      return { ...o, label: to };
    });
    if (!stepChanged) return s;
    changed = true;
    return { ...s, outcomeOptions: options };
  });
  return changed ? out : null;
}

/** Rows that may hold an old label in a JSON column (cheap text prefilter; the JS check decides). */
const mentionsOld = (col: unknown) => sql`${col}::text LIKE ${"%Notlu%"}`; // i18n-ok: prefilter for the earlier label

/** Renames the stored labels; returns the number of rows changed per table. */
export async function upgradeOutcomeLabels(db: Db): Promise<Record<string, number>> {
  const counts: Record<string, number> = {
    workRevisions: 0,
    reviewFiles: 0,
    workflowActions: 0,
    workEvents: 0,
    workflowTemplates: 0,
    workflowInstances: 0,
  };
  for (const [from, to] of OUTCOME_LABEL_RENAMES) {
    counts.workRevisions! += (
      await db
        .update(workRevisions)
        .set({ outcomeLabel: to })
        .where(and(eq(workRevisions.outcomeLabel, from), or(eq(workRevisions.outcome, KIND), eq(workRevisions.outcomeCode, KIND))))
        .returning({ id: workRevisions.id })
    ).length;
    counts.reviewFiles! += (
      await db
        .update(reviewFiles)
        .set({ finalLabel: to })
        .where(and(eq(reviewFiles.finalLabel, from), eq(reviewFiles.finalStatus, KIND)))
        .returning({ id: reviewFiles.id })
    ).length;
    // Answers ({ code, label, response }) and completion records ({ final, code, label }): the label only.
    counts.workflowActions! += (
      await db
        .update(workflowActions)
        .set({ details: sql`jsonb_set(${workflowActions.details}, '{label}', to_jsonb(${to}::text))` })
        .where(
          and(
            sql`${workflowActions.details}->>'label' = ${from}`,
            or(
              eq(workflowActions.outcome, KIND),
              sql`${workflowActions.details}->>'final' = ${KIND}`,
              sql`${workflowActions.details}->>'code' = ${KIND}`,
            ),
          ),
        )
        .returning({ id: workflowActions.id })
    ).length;
    // Work activity: the answer's label (the message there is the reviewer's comment and stays) …
    counts.workEvents! += (
      await db
        .update(workEvents)
        .set({ details: sql`jsonb_set(${workEvents.details}, '{label}', to_jsonb(${to}::text))` })
        .where(and(eq(workEvents.kind, "responded"), sql`${workEvents.details}->>'label' = ${from}`))
        .returning({ id: workEvents.id })
    ).length;
    // … and the decision line, whose message is the outcome label itself.
    counts.workEvents! += (
      await db
        .update(workEvents)
        .set({ message: to })
        .where(and(eq(workEvents.kind, "decided"), eq(workEvents.message, from), sql`${workEvents.details}->>'outcome' = ${KIND}`))
        .returning({ id: workEvents.id })
    ).length;
  }

  for (const row of await db
    .select({ id: workflowTemplates.id, steps: workflowTemplates.steps })
    .from(workflowTemplates)
    .where(mentionsOld(workflowTemplates.steps))) {
    const steps = renameStepOptionLabels(row.steps);
    if (!steps) continue;
    await db.update(workflowTemplates).set({ steps }).where(eq(workflowTemplates.id, row.id));
    counts.workflowTemplates!++;
  }
  for (const row of await db
    .select({ id: workflowInstances.id, template: workflowInstances.template })
    .from(workflowInstances)
    .where(mentionsOld(workflowInstances.template))) {
    const steps = renameStepOptionLabels(row.template.steps ?? []);
    if (!steps) continue;
    await db
      .update(workflowInstances)
      .set({ template: { ...row.template, steps } })
      .where(eq(workflowInstances.id, row.id));
    counts.workflowInstances!++;
  }
  return counts;
}
