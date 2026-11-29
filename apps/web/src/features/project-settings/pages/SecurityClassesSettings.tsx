import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SECURITY_CLASS_CODE_RE, type SecurityClassDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { documentsApi } from "../../documents/api";
import { useLoad, useProject } from "../../../app/context/project";

const RULES = ["hideFromOthers", "restrictDownload", "restrictShare", "restrictOutbound", "watermark", "logAccess"] as const;

/**
 * Proje Ayarları → CDE → Güvenlik sınıfları (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md):
 * the project's classes with their rules and the roles they let through. Project administrators edit
 * the list; other members see it read-only. The server refuses removing a class still in use.
 */
export function SecurityClassesSettings() {
  const { t } = useTranslation(["documents", "common"]);
  const project = useProject();
  const isAdmin = !!project.isProjectAdmin;
  const { data: loaded, error } = useLoad(() => documentsApi.securityClasses(project.id), [project.id]);
  const { data: roles } = useLoad(() => (isAdmin ? api.roles(project.id).catch(() => []) : Promise.resolve([])), [project.id, isAdmin]);
  const [rows, setRows] = useState<SecurityClassDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (loaded) setRows(loaded);
  }, [loaded]);

  if (error) return <p className="error">{error}</p>;
  if (!rows) return null;

  const update = (i: number, patch: Partial<SecurityClassDto>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const valid = rows.length > 0 && rows.every((r) => SECURITY_CLASS_CODE_RE.test(r.code) && r.name.trim()) && new Set(rows.map((r) => r.code)).size === rows.length;

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      // The order on screen is the order of the classes: ranks 0, 10, 20…
      setRows(await documentsApi.saveSecurityClasses(project.id, rows!.map((r, i) => ({ ...r, rank: i * 10 }))));
      setMessage({ ok: true, text: t("securityClass.settings.saved") });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" data-section="security-classes" data-testid="security-classes-settings">
      <h3 style={{ margin: 0 }}>{t("securityClass.settings.title")}</h3>
      <p className="muted small" style={{ margin: 0 }}>
        {t("securityClass.settings.intro")}
      </p>
      <div className="share-table-wrap">
        <table className="phone-cards">
          <thead>
            <tr>
              <th>{t("securityClass.settings.code")}</th>
              <th>{t("securityClass.settings.name")}</th>
              <th>{t("securityClass.settings.rules")}</th>
              <th>{t("securityClass.settings.allowedRoles")}</th>
              {isAdmin && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} data-testid="security-class-row">
                <td>
                  <input
                    className="mono"
                    style={{ width: 110 }}
                    aria-label={t("securityClass.settings.code")}
                    value={r.code}
                    disabled={!isAdmin || !!loaded?.some((l) => l.code === r.code)}
                    onChange={(e) => update(i, { code: e.target.value.toLowerCase() })}
                  />
                </td>
                <td>
                  <input aria-label={t("securityClass.settings.name")} value={r.name} disabled={!isAdmin} onChange={(e) => update(i, { name: e.target.value })} />
                </td>
                <td>
                  {RULES.map((rule) => (
                    <label key={rule} className="row small" style={{ gap: 6, margin: 0, fontWeight: 400 }}>
                      <input type="checkbox" checked={r[rule]} disabled={!isAdmin} onChange={(e) => update(i, { [rule]: e.target.checked })} />
                      {t(`securityClass.settings.rule.${rule}`)}
                    </label>
                  ))}
                </td>
                <td>
                  {isAdmin ? (
                    <select
                      multiple
                      aria-label={t("securityClass.settings.allowedRoles")}
                      value={r.allowedRoleIds}
                      onChange={(e) => update(i, { allowedRoleIds: [...e.target.selectedOptions].map((o) => o.value) })}
                      style={{ minWidth: 160 }}
                    >
                      {(roles ?? []).map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {!r.allowedRoleIds.length && <div className="muted small">{t("securityClass.settings.noRoles")}</div>}
                </td>
                {isAdmin && (
                  <td>
                    <button type="button" className="small" disabled={i === 0} onClick={() => setRows([...rows.slice(0, i - 1), r, rows[i - 1]!, ...rows.slice(i + 1)])} aria-label="↑">
                      ↑
                    </button>{" "}
                    <button type="button" className="small" disabled={rows.length < 2} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                      {t("securityClass.settings.remove")}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {isAdmin && (
        <div className="row">
          <button
            type="button"
            onClick={() =>
              setRows([
                ...rows,
                { code: "", name: "", rank: rows.length * 10, hideFromOthers: false, restrictDownload: false, restrictShare: false, restrictOutbound: false, watermark: false, logAccess: false, allowedRoleIds: [] },
              ])
            }
          >
            {t("securityClass.settings.add")}
          </button>
          <div className="spacer" />
          <button className="primary" disabled={busy || !valid} onClick={() => void save()} data-testid="security-classes-save">
            {t("securityClass.settings.save")}
          </button>
        </div>
      )}
      {message && <p className={message.ok ? "muted small" : "error"}>{message.text}</p>}
    </section>
  );
}
