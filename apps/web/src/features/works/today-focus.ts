/**
 * "Bugün" by role (#207 §6): a site person sees forms and issues first, a consultant the approvals, a
 * designer the work and replies. Project roles are free names, so the focus is guessed from them and the
 * person can change it on the page (remembered per project in this browser).
 */
import { foldTr, TODAY_MINE_GROUPS, type TodayMineGroup } from "@sitekeep/shared";

/** "Şantiye Şefi" → "santiye sefi": role names compared without Turkish letters. */
const fold = (s: string) => foldTr(s).replace(/ş/g, "s").replace(/ç/g, "c").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ö/g, "o");

export const TODAY_FOCI = ["all", "field", "approver", "design"] as const;
export type TodayFocus = (typeof TODAY_FOCI)[number];

/** Groups first for each focus; the others follow in their usual order. */
const FIRST: Record<TodayFocus, TodayMineGroup[]> = {
  all: [],
  field: ["forms", "issues", "actions"],
  approver: ["tasks", "receipts", "replies"],
  design: ["works", "replies", "tasks"],
};

/** Words in a role name ("Saha Mühendisi", "Kontrol Müşaviri"…), Turkish letters folded. */
const WORDS: [TodayFocus, RegExp][] = [
  ["field", /\b(saha|santiye|site|field|formen|ustabasi|isg|kalite|qc)/],
  ["approver", /\b(musavir|danisman|consultant|onay|approv|isveren|employer|client|kontrol|denetim|supervis)/],
  ["design", /\b(tasarim|design|mimar|architect|proje muhendisi|statik|mekanik|elektrik|bim|modelle)/],
];

export function guessFocus(roleNames: readonly string[]): TodayFocus {
  const names = roleNames.map(fold);
  for (const [focus, re] of WORDS) if (names.some((n) => re.test(n))) return focus;
  return "all";
}

export function orderGroups(focus: TodayFocus): TodayMineGroup[] {
  const first = FIRST[focus];
  return [...first, ...TODAY_MINE_GROUPS.filter((g) => !first.includes(g))];
}

export const focusKey = (projectId: string) => `cde.today.focus.${projectId}`;
