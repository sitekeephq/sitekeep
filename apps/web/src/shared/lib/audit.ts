/**
 * Texts of audit log rows (docs/features/AUDIT_LOG.md): the action's label (projectSettings
 * activity.events.*, a humanised action when unknown; the test apps/server/test/architecture/audit-actions.test.ts keeps that rare) and a one-line summary of its details.
 */
import type { AuditEntryDto } from "@sitekeep/shared";
import { i18n } from "../../i18n";

/** An action without a label as text: "contract.quantity_bindings_updated" reads "Contract quantity bindings updated". */
export function humaniseAction(action: string): string {
  const text = action.replace(/[._]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function auditActionLabel(action: string): string {
  return i18n.t(`projectSettings:activity.events.${action}` as never, { defaultValue: humaniseAction(action) }) as string;
}

const SUMMARY_KEYS = ["tool", "name", "title", "number", "version", "email", "count"];

/** Label of a details key (projectSettings activity.detailKeys.*); unknown keys as "Some key". */
function detailLabel(key: string): string {
  const fallback = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
  return i18n.t(`projectSettings:activity.detailKeys.${key}` as never, { defaultValue: fallback }) as string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A details value as text (booleans Evet/Hayır, known codes translated); null = not worth showing. */
function detailValue(key: string, v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return i18n.t(v ? "common:actions.yes" : "common:actions.no") as string;
  if (typeof v === "number") return v.toLocaleString(i18n.language);
  if (typeof v === "string") {
    if (UUID.test(v)) return null;
    return i18n.t(`projectSettings:activity.detailValues.${key}.${v}` as never, { defaultValue: v.length > 80 ? `${v.slice(0, 80)}…` : v }) as string;
  }
  if (Array.isArray(v)) {
    const items = v.map((x) => detailValue(key, x)).filter((x): x is string => !!x);
    return items.length ? items.slice(0, 5).join(", ") + (items.length > 5 ? ` (+${items.length - 5})` : "") : null;
  }
  const named = v as { name?: unknown };
  return typeof named.name === "string" ? named.name : null;
}

/** Ids and hashes are for the CSV export, not the one-line summary. */
const HIDDEN_DETAIL = /(Id|Ids|Hash|_id)$|^(id|ip|userAgent|token)$/;

export function auditSummary(e: Pick<AuditEntryDto, "action" | "details" | "targetName">): string {
  const d = e.details;
  if (e.action === "cde.transition" && d) {
    const state = (s: unknown) => (s ? (i18n.t(`cde:states.${String(s)}` as never, { defaultValue: String(s) }) as string) : "—");
    const mode = i18n.t(`cde:modes.${String(d.mode)}` as never, { defaultValue: String(d.mode ?? "") }) as string;
    return [e.targetName, `${state(d.fromState)} → ${state(d.toState)}`, mode, d.reason ? String(d.reason) : null].filter(Boolean).join(" · ");
  }
  // ISO-12: the archive copy names what replaced it, the new publication what it replaced.
  if ((e.action === "cde.superseded" || e.action === "review.file_copied") && d && (d.supersededBy || d.supersedes)) {
    const ref = (x: unknown) => {
      const r = x as { name?: unknown; version?: unknown; revisionCode?: unknown };
      return [`${String(r.name ?? "?")} V${String(r.version ?? "?")}`, r.revisionCode ? String(r.revisionCode) : null].filter(Boolean).join(" · ");
    };
    const own = [e.targetName ?? (d.name !== undefined ? String(d.name) : null), d.version !== undefined ? `${detailLabel("version")}: ${String(d.version)}` : null];
    const link = d.supersededBy
      ? i18n.t("cde:supersession.summaryBy", { target: ref(d.supersededBy) })
      : i18n.t("cde:supersession.summarySupersedes", { target: (d.supersedes as unknown[]).map(ref).join(", ") });
    return [...own, link].filter(Boolean).join(" · ");
  }
  if (e.action === "file.viewed" && d) {
    const kind = i18n.t(`cde:audit.viewKinds.${String(d.kind)}` as never, { defaultValue: String(d.kind ?? "") }) as string;
    return [e.targetName, kind].filter(Boolean).join(" · ");
  }
  const parts: string[] = [];
  if (e.targetName && d?.name === undefined) parts.push(e.targetName);
  if (d) for (const k of SUMMARY_KEYS) if (d[k] !== undefined) parts.push(`${detailLabel(k)}: ${String(d[k])}`);
  // Approval delegation (#190): the person is the delegate, acting for this one ("X adına Y").
  const behalf = d?.onBehalfOf as { name?: unknown } | undefined;
  if (behalf && typeof behalf === "object" && behalf.name)
    parts.push(i18n.t("projectSettings:activity.onBehalfOf", { name: String(behalf.name) }) as string);
  if (parts.length || !d) return parts.join(" · ");
  // Anything else (security log: {"provider":"google","provisioned":false}) as "Label: value" pairs.
  const rest: string[] = [];
  for (const [k, v] of Object.entries(d)) {
    if (HIDDEN_DETAIL.test(k)) continue;
    const text = detailValue(k, v);
    if (text) rest.push(`${detailLabel(k)}: ${text}`);
  }
  return rest.join(" · ");
}
