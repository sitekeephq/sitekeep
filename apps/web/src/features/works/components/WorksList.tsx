import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { WorkSummaryDto } from "@sitekeep/shared";
import { formatDate, formatDay } from "../../../shared/api/api";
import { GroupBar, GroupButton } from "../../../shared/ui/GroupToggle";
import { useGroupOpen } from "../../../shared/ui/useGroupOpen";
import { dueClass, WorkStatusBadge } from "./work-status";
import "../record-list-number.css";

/** Optional columns of the list (number, title and status are always shown). */
export const WORK_COLUMNS = ["type", "party", "ball", "assignee", "due", "date"] as const;
export type WorkColumn = (typeof WORK_COLUMNS)[number];
const COLUMN_STORAGE = "works.columns";

/** The columns the user picked (kept in this browser; all of them when nothing was saved). */
export function loadColumns(): Set<WorkColumn> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMN_STORAGE) ?? "null") as unknown;
    if (Array.isArray(raw)) return new Set(WORK_COLUMNS.filter((c) => raw.includes(c)));
  } catch {
    /* storage unavailable: show everything */
  }
  return new Set(WORK_COLUMNS);
}
export function saveColumns(cols: Set<WorkColumn>): void {
  try {
    localStorage.setItem(COLUMN_STORAGE, JSON.stringify([...cols]));
  } catch {
    /* a per-browser convenience only */
  }
}

interface WorkGroup {
  key: string;
  label: string;
  rows: WorkSummaryDto[];
}

export function WorksTable({
  groups,
  works,
  selectedId,
  companyNames,
  memberNames,
  emptyText,
  onOpen,
  columns = new Set(WORK_COLUMNS),
  checked,
  onCheck,
}: {
  groups: WorkGroup[];
  works: WorkSummaryDto[] | null | undefined;
  selectedId: string | undefined;
  companyNames: Map<string, string>;
  /** User id → name: an action row shows the person responsible instead of sender → recipient. */
  memberNames?: Map<string, string>;
  emptyText: string;
  onOpen(id: string): void;
  columns?: ReadonlySet<WorkColumn>;
  /** Bulk selection: checked ids and the toggle (one id, or all the shown ids when `ids` has several). */
  checked?: ReadonlySet<string>;
  onCheck?(ids: string[], on: boolean): void;
}) {
  const { t } = useTranslation(["works", "common"]);
  const labeled = groups.filter((g) => g.label);
  const selectedKey = labeled.find((g) => g.rows.some((w) => w.id === selectedId))?.key ?? null;
  const shown = (works ?? []).map((w) => w.id);
  const allChecked = shown.length > 0 && shown.every((id) => checked?.has(id));
  const span = 3 + columns.size + (onCheck ? 1 : 0);
  const openGroups = useGroupOpen(labeled.map((g) => g.key), selectedKey);
  return (
    <div className="card table-scroll" style={{ padding: 0 }}>
      {labeled.length > 0 && (
        <GroupBar
          expandLabel={t("list.groups.expandAll")}
          collapseLabel={t("list.groups.collapseAll")}
          onExpand={openGroups.expandAll}
          onCollapse={openGroups.collapseAll}
        />
      )}
      <table className="works-table">
        <thead>
          <tr>
            {onCheck && (
              <th style={{ width: 32 }}>
                <input type="checkbox" aria-label={t("list.bulk.selectAll")} checked={allChecked} onChange={(e) => onCheck(shown, e.target.checked)} />
              </th>
            )}
            <th style={{ width: 180 }}>{t("common:fields.number")}</th>
            <th>{t("common:fields.title")}</th>
            {columns.has("type") && <th className="col-type" style={{ width: 96 }}>{t("list.columns.type")}</th>}
            <th style={{ width: 104 }}>{t("common:fields.status")}</th>
            {columns.has("party") && <th className="col-party" style={{ width: 150 }}>{t("list.columns.party")}</th>}
            {columns.has("ball") && <th className="col-ball" style={{ width: 130 }}>{t("list.columns.ball")}</th>}
            {columns.has("assignee") && <th className="col-assignee" style={{ width: 120 }}>{t("list.columns.assignee")}</th>}
            {columns.has("due") && <th className="col-due" style={{ width: 90 }}>{t("common:fields.dueDate")}</th>}
            {columns.has("date") && <th className="col-date" style={{ width: 96 }}>{t("common:fields.date")}</th>}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const grouped = !!g.label;
            const open = !grouped || openGroups.isOpen(g.key);
            return (
              <Fragment key={g.key || "all"}>
                {grouped && (
                  <tr className="work-group">
                    <th colSpan={span}>
                      <GroupButton
                        open={open}
                        label={g.label}
                        count={g.rows.length}
                        expandLabel={t("list.groups.expand", { name: g.label })}
                        collapseLabel={t("list.groups.collapse", { name: g.label })}
                        onToggle={() => openGroups.toggle(g.key)}
                      />
                    </th>
                  </tr>
                )}
                {open &&
                  g.rows.map((w) => (
                    <tr key={w.id} className={`clickable${w.id === selectedId ? " selected" : ""}`} onClick={() => onOpen(w.id)}>
                      {onCheck && (
                        <td onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" aria-label={t("list.bulk.select", { number: w.number })} checked={!!checked?.has(w.id)} onChange={(e) => onCheck([w.id], e.target.checked)} />
                        </td>
                      )}
                      <td className="mono">{w.number}</td>
                      <td>
                        {w.title}
                        {w.replyRequired && !w.closed && (
                          <span className="badge warn" style={{ marginLeft: 6 }}>
                            {t("list.badges.replyAwaited")}
                          </span>
                        )}
                      </td>
                      {columns.has("type") && <td className="muted small col-type">{w.typeName}</td>}
                      <td>
                        <WorkStatusBadge w={w} />
                      </td>
                      {columns.has("party") && (
                        <td className="muted small col-party">
                          {w.category === "action" ? (
                            (w.assigneeUserId && memberNames?.get(w.assigneeUserId)) || "—"
                          ) : (
                            <>
                              {(w.fromCompanyId && companyNames.get(w.fromCompanyId)) || "—"} →{" "}
                              {w.toCompanyIds.map((c) => companyNames.get(c) ?? "?").join(", ") || "—"}
                            </>
                          )}
                        </td>
                      )}
                      {columns.has("ball") && (
                        <td className="small col-ball">{w.ballCompanyIds?.map((c) => companyNames.get(c) ?? "?").join(", ") || "—"}</td>
                      )}
                      {columns.has("assignee") && <td className="small col-assignee">{w.assigneeName ?? "—"}</td>}
                      {columns.has("due") && <td className={`small col-due${dueClass(w)}`}>{w.dueDate ? formatDay(w.dueDate) : "—"}</td>}
                      {columns.has("date") && <td className="muted small col-date">{formatDate(w.createdAt)}</td>}
                    </tr>
                  ))}
              </Fragment>
            );
          })}
          {works?.length === 0 && (
            <tr>
              <td colSpan={span} className="muted" style={{ textAlign: "center", padding: 32 }}>
                {emptyText}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
