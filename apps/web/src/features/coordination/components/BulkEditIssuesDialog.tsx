/** Bulk edit of the picked issues: only the fields that are set change. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CompanyDto, IssuePriority, IssueStatus, MemberDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { useProject } from "../../../app/context/project";
import { Dialog } from "../../../shared/ui/Dialog";
import { useLabel } from "../../../i18n";
import { DateInput } from "../../../shared/ui/DateInput";

const STATUSES: IssueStatus[] = ["open", "in_progress", "in_review", "closed"];
const PRIORITIES: IssuePriority[] = ["low", "normal", "high", "critical"];

export function BulkEditIssuesDialog({
  ids,
  members,
  companies,
  onClose,
  onDone,
}: {
  ids: string[];
  members: MemberDto[] | null | undefined;
  companies: CompanyDto[] | null | undefined;
  onClose(): void;
  onDone(): void;
}) {
  const { t } = useTranslation(["coordination", "common"]);
  const label = useLabel();
  const project = useProject();
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [assignee, setAssignee] = useState("");
  const [firm, setFirm] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ updated: number; skipped: number } | null>(null);
  const patch = {
    ...(status && { status: status as IssueStatus }),
    ...(priority && { priority: priority as IssuePriority }),
    ...(assignee && { assigneeUserId: assignee }),
    ...(firm && { assigneeCompanyId: firm }),
    ...(due && { dueDate: due }),
  };
  const empty = Object.keys(patch).length === 0;

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.bulkEditIssues(project.id, ids, patch);
      setResult({ updated: r.updated.length, skipped: r.skipped.length });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("bulk.title", { count: ids.length })} onClose={onClose}>
      {result ? (
        <>
          <p className="success" role="status">
            {t("bulk.done", { count: result.updated })}
            {result.skipped > 0 && ` ${t("bulk.skipped", { count: result.skipped })}`}
          </p>
          <div className="dialog-actions">
            <button className="primary" onClick={onClose}>{t("common:actions.close")}</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">{t("bulk.hint")}</p>
          <div className="row wrap">
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label htmlFor="bulk-status">{t("common:fields.status")}</label>
              <select id="bulk-status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">{t("bulk.unchanged")}</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>{label("issueStatus", s)}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label htmlFor="bulk-priority">{t("common:fields.priority")}</label>
              <select id="bulk-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="">{t("bulk.unchanged")}</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>{label("issuePriority", p)}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="row wrap">
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label htmlFor="bulk-assignee">{t("common:fields.assignee")}</label>
              <select id="bulk-assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">{t("bulk.unchanged")}</option>
                {members?.map((m) => (
                  <option key={m.userId} value={m.userId}>{m.name}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label htmlFor="bulk-firm">{t("issues.columns.responsibleFirm")}</label>
              <select id="bulk-firm" value={firm} onChange={(e) => setFirm(e.target.value)}>
                <option value="">{t("bulk.unchanged")}</option>
                {companies?.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>
          <label htmlFor="bulk-due">{t("common:fields.dueDate")}</label>
          <DateInput id="bulk-due" value={due} onChange={(v) => setDue(v)} />
          {error && <p className="error">{error}</p>}
          <div className="dialog-actions">
            <button onClick={onClose}>{t("common:actions.cancel")}</button>
            <button className="primary" disabled={empty || busy} onClick={() => void apply()}>
              {t("bulk.apply", { count: ids.length })}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
