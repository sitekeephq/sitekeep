import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TEMPLATE_ISSUE_FIELD_TYPES, type IssueFieldType } from "@sitekeep/shared";
import { api, type IssueFieldSetting } from "../../../shared/api/api";
import { useLoad, useProject } from "../../../app/context/project";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

interface Row extends IssueFieldSetting {
  /** Options as typed (one per line). */
  optionsText: string;
  /** Name when loaded: a field that issues use keeps its name (values are stored by name). */
  savedName?: string;
}

const toRow = (f: IssueFieldSetting): Row => ({ ...f, optionsText: (f.options ?? []).join("\n"), savedName: f.name });

/**
 * Proje Ayarları → Sorun Alanları: the project's custom issue fields (name, type, list options,
 * required, active, order). A field issues hold values for is deactivated instead of removed, and
 * keeps its name and type.
 */
export function IssueFieldsSettings() {
  const { t } = useTranslation(["coordination", "common"]);
  const project = useProject();
  const { data, error, setData } = useLoad(() => api.issueFields(project.id), [project.id]);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (data) setRows(data.fields.map(toRow));
  }, [data]);

  if (error) return <p className="error">{error}</p>;
  if (!rows) return <LoadingIndicator />;

  const patch = (n: number, p: Partial<Row>) => setRows((list) => list!.map((r, i) => (i === n ? { ...r, ...p } : r)));
  const move = (n: number, d: -1 | 1) =>
    setRows((list) => {
      const next = [...list!];
      const [r] = next.splice(n, 1);
      next.splice(n + d, 0, r!);
      return next;
    });

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const saved = await api.saveIssueFields(
        project.id,
        rows!.map((r) => ({
          name: r.name.trim(),
          type: r.type,
          ...(r.type === "list" ? { options: r.optionsText.split("\n").map((o) => o.trim()).filter(Boolean) } : {}),
          ...(r.required ? { required: true } : {}),
          ...(r.active === false ? { active: false } : {}),
        })),
      );
      setData(saved);
      setMsg({ ok: true, text: t("issueFieldSettings.saved") });
      window.dispatchEvent(new Event("cde:project-changed"));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" data-testid="issue-field-settings">
      <h2 style={{ marginTop: 0 }}>{t("issueFieldSettings.heading")}</h2>
      <p className="muted small">{t("issueFieldSettings.hint")}</p>
      {rows.length === 0 && <p className="muted">{t("issueFieldSettings.empty")}</p>}
      <div className="stack">
        {rows.map((r, n) => {
          const used = (r.used ?? 0) > 0 && !!r.savedName;
          return (
            <fieldset key={n} className="card" style={{ margin: 0 }} data-testid="issue-field-row">
              <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
                <label style={{ flex: "2 1 180px" }}>
                  <span className="small muted">{t("issueFieldSettings.name")}</span>
                  <input value={r.name} maxLength={100} disabled={used} onChange={(e) => patch(n, { name: e.target.value })} aria-label={t("issueFieldSettings.name")} />
                </label>
                <label style={{ flex: "1 1 140px" }}>
                  <span className="small muted">{t("issueFieldSettings.type")}</span>
                  <select value={r.type} disabled={used} onChange={(e) => patch(n, { type: e.target.value as IssueFieldType })} aria-label={t("issueFieldSettings.type")}>
                    {TEMPLATE_ISSUE_FIELD_TYPES.map((ty) => (
                      <option key={ty} value={ty}>
                        {t(`issueFieldSettings.types.${ty}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check" style={{ margin: 0 }}>
                  <input type="checkbox" checked={!!r.required} disabled={r.type === "checkbox"} onChange={(e) => patch(n, { required: e.target.checked })} />{" "}
                  {t("issueFieldSettings.required")}
                </label>
                <label className="check" style={{ margin: 0 }}>
                  <input type="checkbox" checked={r.active !== false} onChange={(e) => patch(n, { active: e.target.checked ? undefined : false })} />{" "}
                  {t("issueFieldSettings.active")}
                </label>
                <div className="row" style={{ gap: 4 }}>
                  <button type="button" className="ghost small" disabled={n === 0} onClick={() => move(n, -1)} aria-label={t("issueFieldSettings.up", { name: r.name })}>
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ghost small"
                    disabled={n === rows.length - 1}
                    onClick={() => move(n, 1)}
                    aria-label={t("issueFieldSettings.down", { name: r.name })}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="ghost small danger"
                    disabled={used}
                    title={used ? t("issueFieldSettings.inUse", { count: r.used }) : undefined}
                    onClick={() => setRows((list) => list!.filter((_, i) => i !== n))}
                  >
                    {t("common:actions.remove")}
                  </button>
                </div>
              </div>
              {r.type === "list" && (
                <label>
                  <span className="small muted">{t("issueFieldSettings.options")}</span>
                  <textarea rows={3} value={r.optionsText} onChange={(e) => patch(n, { optionsText: e.target.value })} aria-label={t("issueFieldSettings.options")} />
                </label>
              )}
              {used && <p className="small muted" style={{ margin: 0 }}>{t("issueFieldSettings.inUse", { count: r.used })}</p>}
            </fieldset>
          );
        })}
      </div>
      <div className="row wrap" style={{ marginTop: 12, gap: 8 }}>
        <button type="button" onClick={() => setRows((list) => [...list!, { name: "", type: "text", optionsText: "" }])} data-testid="issue-field-add">
          {t("issueFieldSettings.add")}
        </button>
        <div className="spacer" />
        <button type="button" className="primary" disabled={busy || rows.some((r) => !r.name.trim())} onClick={() => void save()} data-testid="issue-field-save">
          {t("common:actions.save")}
        </button>
      </div>
      {msg && <p className={msg.ok ? "ok" : "error"}>{msg.text}</p>}
    </div>
  );
}
