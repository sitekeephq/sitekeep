import type { OutcomeCode } from "./workflow-primitives.js";

/**
 * The approval vocabulary: the ONE place the Turkish words for review and approval results are
 * written. Outcome labels, file approval status, outcome kinds, submittal statuses and answers,
 * form-flow nouns, e-mails, reports and filters all derive from it, so renaming a word (e.g.
 * "Notlu Onaylandı" → "Şartlı Onaylandı" in #219) is a one-line change here. The keys (`approved_with_comments`,
 * the work status `notlu_onay`) are stored data and never change. Other languages live in the
 * locale files (packages/shared/src/locales/<lang>/labels.json, tables `outcome` / `approvalStatus`).
 *
 * - `result`: the decision as a status ("Onaylandı").
 * - `noun`: the short noun ("Onay"), used in flow summaries and option pickers.
 * - `workStatus`: the submittal item status, when it reads differently from `result`.
 */
export const APPROVAL_TERMS_TR = {
  approved: { result: "Onaylandı", noun: "Onay" },
  approved_with_comments: { result: "Şartlı Onaylandı", noun: "Şartlı Onay" },
  reviewed: { result: "Görüldü", noun: "Görüldü" },
  revise_resubmit: { result: "Revize Et, Tekrar Gönder", noun: "İade", workStatus: "Revize Et ve Tekrar Gönder" },
  rejected: { result: "Reddedildi", noun: "Ret" },
} as const satisfies Record<OutcomeCode, { result: string; noun: string; workStatus?: string }>;

/** Turkish result label of an outcome code ("Onaylandı"). */
export function approvalResultTr(code: OutcomeCode): string {
  return APPROVAL_TERMS_TR[code].result;
}

/** Turkish work-status label of an outcome code (submittal items: "Revize Et ve Tekrar Gönder"). */
export function approvalWorkStatusTr(code: OutcomeCode): string {
  const t: { result: string; workStatus?: string } = APPROVAL_TERMS_TR[code];
  return t.workStatus ?? t.result;
}

/** Turkish short noun of an outcome code ("Onay", "Şartlı Onay", "İade"). */
export function approvalNounTr(code: OutcomeCode): string {
  return APPROVAL_TERMS_TR[code].noun;
}
