/** Administration → Sign-in security (docs/features/SIGN_IN_SECURITY.md). */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SIGN_IN_SECURITY_LIMITS, type SignInSecuritySettings, type TwoFactorRequirement } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { securityApi } from "../../../shared/api/api-security";
import { securityLogApi } from "../../../shared/api/api-security-log";
import { useLoad } from "../../../app/context/project";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { AdminOidcSection } from "./AdminOidc";
import { SecurityAlertSettingsCard } from "./AdminSecurityLog";

type NumberKey = keyof typeof SIGN_IN_SECURITY_LIMITS;
const NUMBER_FIELDS: NumberKey[] = ["failureLimit", "ipFailureLimit", "failureWindowMinutes", "sessionAbsoluteDays", "sessionIdleHours"];

export function AdminSecuritySection() {
  const { t } = useTranslation(["admin", "common"]);
  const { data, reload } = useLoad(() => securityApi.settings(), []);
  const { data: companies } = useLoad(() => api.companies(), []);
  const { data: projects } = useLoad(() => securityLogApi.projects(), []);
  const [form, setForm] = useState<SignInSecuritySettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (data) setForm(data);
  }, [data]);

  if (!form) return <LoadingIndicator />;

  async function save() {
    if (!form) return;
    setBusy(true);
    setMsg(null);
    try {
      setForm(await securityApi.updateSettings(form));
      setMsg({ ok: true, text: t("security.saved") });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" data-testid="admin-security">
      <div className="card">
        <h2 style={{ marginTop: 0 }}>{t("security.title")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("security.description")}
        </p>

        <h3>{t("security.twoFactor.heading")}</h3>
        <label htmlFor="require-two-factor">{t("security.twoFactor.require")}</label>
        <select
          id="require-two-factor"
          value={form.requireTwoFactor}
          onChange={(e) => setForm({ ...form, requireTwoFactor: e.target.value as TwoFactorRequirement })}
        >
          <option value="off">{t("security.twoFactor.options.off")}</option>
          <option value="admins">{t("security.twoFactor.options.admins")}</option>
          <option value="all">{t("security.twoFactor.options.all")}</option>
        </select>
        <ScopePicker
          id="require-two-factor-companies"
          label={t("security.twoFactor.companies")}
          help={t("security.twoFactor.companiesHelp")}
          options={companies?.map((c) => ({ id: c.id, label: c.name })) ?? null}
          value={form.requireTwoFactorCompanyIds}
          onChange={(ids) => setForm({ ...form, requireTwoFactorCompanyIds: ids })}
        />
        <ScopePicker
          id="require-two-factor-projects"
          label={t("security.twoFactor.projects")}
          help={t("security.twoFactor.projectsHelp")}
          options={projects?.map((p) => ({ id: p.id, label: p.code ? `${p.code} · ${p.name}` : p.name })) ?? null}
          value={form.requireTwoFactorProjectIds}
          onChange={(ids) => setForm({ ...form, requireTwoFactorProjectIds: ids })}
        />
        <p className="muted small">{t("security.twoFactor.help")}</p>

        <h3>{t("security.limits.heading")}</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
          {NUMBER_FIELDS.map((k) => (
            <div key={k}>
              <label htmlFor={`security-${k}`}>{t(`security.fields.${k}`)}</label>
              <input
                id={`security-${k}`}
                type="number"
                style={{ width: "100%", minWidth: 0, boxSizing: "border-box" }}
                min={SIGN_IN_SECURITY_LIMITS[k][0]}
                max={SIGN_IN_SECURITY_LIMITS[k][1]}
                value={form[k]}
                onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })}
              />
              <div className="muted small" style={{ overflowWrap: "anywhere" }}>{t(`security.help.${k}`)}</div>
            </div>
          ))}
        </div>
        {msg && <p className={msg.ok ? "success" : "error"}>{msg.text}</p>}
        <div className="dialog-actions">
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {t("common:actions.save")}
          </button>
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{t("security.unlock.heading")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("security.unlock.description")}
        </p>
        <button
          disabled={busy}
          onClick={() =>
            void securityApi.unlock().then(
              () => setMsg({ ok: true, text: t("security.unlock.done") }),
              (e: Error) => setMsg({ ok: false, text: e.message }),
            )
          }
        >
          {t("security.unlock.action")}
        </button>
      </div>

      <AdminOidcSection />
      <SecurityAlertSettingsCard />
    </div>
  );
}

/** Chosen companies or projects as removable tags, and a list to add one more. */
function ScopePicker({
  id,
  label,
  help,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  options: { id: string; label: string }[] | null;
  value: string[];
  onChange(ids: string[]): void;
}) {
  const { t } = useTranslation(["admin", "common"]);
  const name = (v: string) => options?.find((o) => o.id === v)?.label ?? v;
  const rest = (options ?? []).filter((o) => !value.includes(o.id)).sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div style={{ marginTop: 12 }} data-testid={id}>
      <label htmlFor={id}>{label}</label>
      {value.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "4px 0 6px" }}>
          {value.map((v) => (
            <span key={v} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              {name(v)}
              <button
                type="button"
                className="link-button"
                aria-label={t("security.twoFactor.remove", { name: name(v) })}
                title={t("common:actions.remove")}
                onClick={() => onChange(value.filter((x) => x !== v))}
                style={{ lineHeight: 1, textDecoration: "none" }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <select
        id={id}
        value=""
        disabled={!options || rest.length === 0}
        onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        style={{ maxWidth: "100%" }}
      >
        <option value="">{t("security.twoFactor.add")}</option>
        {rest.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <div className="muted small">{help}</div>
    </div>
  );
}
