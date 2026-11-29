/**
 * Yönetim → E-posta (SMTP): server, port, security, sign-in, sender and Reply-To; the password is stored
 * encrypted and never shown ("change" only); a test e-mail goes to the typed address only. When the
 * environment (CDE_SMTP_URL / CDE_SMTP_FROM) decides, the fields are locked. The on/off switch is the
 * "SMTP" connection of the Privacy Centre.
 */
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { SMTP_AUTH, SMTP_SECURITY, type SmtpSettingsDto, type SmtpSettingsInput, type SmtpTestResultDto } from "@sitekeep/shared";
import { smtpApi } from "../../../shared/api/api-smtp";
import { useLoad } from "../../../app/context/project";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

interface Draft {
  host: string;
  port: string;
  security: SmtpSettingsInput["security"];
  auth: SmtpSettingsInput["auth"];
  user: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  /** Typed new password; "" with `changePassword` off keeps the stored one. */
  password: string;
  changePassword: boolean;
  removePassword: boolean;
}

const toDraft = (s: SmtpSettingsDto): Draft => ({
  host: s.host,
  port: String(s.port),
  security: s.security,
  auth: s.auth,
  user: s.user,
  fromName: s.fromName,
  fromAddress: s.fromAddress,
  replyTo: s.replyTo,
  password: "",
  changePassword: !s.hasPassword,
  removePassword: false,
});

/** Default port of a security choice, offered when the port still has the other choice's default. */
const DEFAULT_PORT = { none: "25", starttls: "587", ssl: "465" } as const;

function toInput(d: Draft, hasPassword: boolean): SmtpSettingsInput {
  const input: SmtpSettingsInput = {
    host: d.host.trim(),
    port: Number(d.port),
    security: d.security,
    auth: d.auth,
    user: d.auth === "password" ? d.user.trim() : "",
    fromName: d.fromName.trim(),
    fromAddress: d.fromAddress.trim(),
    replyTo: d.replyTo.trim(),
  };
  if (d.auth === "password") {
    if (d.removePassword) input.password = "";
    else if (d.password && (d.changePassword || !hasPassword)) input.password = d.password;
  }
  return input;
}

export function AdminSmtpSection() {
  const { t } = useTranslation(["admin", "common"]);
  const { data, error, setData } = useLoad(() => smtpApi.get(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [to, setTo] = useState("");
  const [test, setTest] = useState<SmtpTestResultDto | "running" | string | null>(null);

  useEffect(() => {
    if (data) setDraft(toDraft(data));
  }, [data]);

  if (error) return <p className="error">{error}</p>;
  if (!data || !draft) return <LoadingIndicator />;
  const d = draft;
  const locked = data.locked;
  const set = (p: Partial<Draft>) => setDraft({ ...d, ...p });

  async function save() {
    setMsg(null);
    setSaved(false);
    try {
      setData(await smtpApi.save(toInput(d, data!.hasPassword)));
      setSaved(true);
      setTest(null);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  async function runTest() {
    setTest("running");
    try {
      setTest(await smtpApi.test(to.trim(), locked ? undefined : toInput(d, data!.hasPassword)));
    } catch (e) {
      setTest((e as Error).message);
    }
  }

  const sourceKey = data.source === "env" ? "fromEnv" : data.source === "settings" ? "fromSettings" : "none";
  return (
    <div className="stack">
      {msg && <p className="error">{msg}</p>}
      <div className="card">
        <div className="row wrap" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>{t("smtp.title")}</h2>
          <span className={`badge ${data.configured ? "ok" : "warn"}`}>{t(`smtp.source.${sourceKey}`)}</span>
        </div>
        <p className="muted small" style={{ marginTop: 0 }}>
          <Trans t={t} i18nKey="smtp.intro" components={{ code: <code /> }} />
        </p>
        {locked && (
          <p className="notice">
            <Trans t={t} i18nKey="smtp.lockedNotice" components={{ code: <code /> }} />
          </p>
        )}
        {!data.privacyEnabled && (
          <p className="notice">
            <Trans t={t} i18nKey="smtp.privacyOff" components={{ link: <Link to="/administration?tab=privacy" /> }} />
          </p>
        )}

        <label>{t("smtp.fields.host")}</label>
        <input className="mono" disabled={locked} value={d.host} placeholder={t("smtp.placeholder.host")} onChange={(e) => set({ host: e.target.value })} />
        <label>{t("smtp.fields.port")}</label>
        <input className="mono" style={{ width: 120 }} disabled={locked} inputMode="numeric" value={d.port} onChange={(e) => set({ port: e.target.value.replace(/\D/g, "") })} />
        <label>{t("smtp.fields.security")}</label>
        <select
          style={{ width: "auto" }}
          disabled={locked}
          value={d.security}
          onChange={(e) => {
            const security = e.target.value as Draft["security"];
            const portIsDefault = Object.values(DEFAULT_PORT).includes(d.port as never);
            set({ security, ...(portIsDefault ? { port: DEFAULT_PORT[security] } : {}) });
          }}
        >
          {SMTP_SECURITY.map((k) => (
            <option key={k} value={k}>
              {t(`smtp.security.${k}`)}
            </option>
          ))}
        </select>
        <label>{t("smtp.fields.auth")}</label>
        <select style={{ width: "auto" }} disabled={locked} value={d.auth} onChange={(e) => set({ auth: e.target.value as Draft["auth"] })}>
          {SMTP_AUTH.map((k) => (
            <option key={k} value={k}>
              {t(`smtp.auth.${k}`)}
            </option>
          ))}
        </select>
        {d.auth === "password" && (
          <>
            <label>{t("smtp.fields.user")}</label>
            <input disabled={locked} autoComplete="off" value={d.user} onChange={(e) => set({ user: e.target.value })} />
            <label>{t("smtp.fields.password")}</label>
            {data.hasPassword && !d.changePassword && !d.removePassword ? (
              <div className="row" style={{ gap: 8 }}>
                <span className="muted">{t("smtp.passwordStored")}</span>
                {!locked && (
                  <>
                    <button type="button" className="small" onClick={() => set({ changePassword: true })}>
                      {t("smtp.actions.changePassword")}
                    </button>
                    <button type="button" className="small" onClick={() => set({ removePassword: true })}>
                      {t("smtp.actions.removePassword")}
                    </button>
                  </>
                )}
              </div>
            ) : d.removePassword ? (
              <div className="row" style={{ gap: 8 }}>
                <span className="muted">{t("smtp.passwordRemoved")}</span>
                <button type="button" className="small" onClick={() => set({ removePassword: false })}>
                  {t("common:actions.cancel")}
                </button>
              </div>
            ) : (
              <input type="password" autoComplete="new-password" disabled={locked} value={d.password} onChange={(e) => set({ password: e.target.value })} />
            )}
          </>
        )}
        <label>{t("smtp.fields.fromName")}</label>
        <input disabled={locked} value={d.fromName} placeholder={t("smtp.placeholder.fromName")} onChange={(e) => set({ fromName: e.target.value })} />
        <label>{t("smtp.fields.fromAddress")}</label>
        <input disabled={locked} type="email" value={d.fromAddress} placeholder={t("smtp.placeholder.fromAddress")} onChange={(e) => set({ fromAddress: e.target.value })} />
        <label>{t("smtp.fields.replyTo")}</label>
        <input disabled={locked} type="email" value={d.replyTo} placeholder={t("smtp.replyToPlaceholder")} onChange={(e) => set({ replyTo: e.target.value })} />

        {!locked && (
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button className="primary" onClick={() => void save()}>
              {t("common:actions.save")}
            </button>
            {saved && <span className="muted small">{t("smtp.saved")}</span>}
          </div>
        )}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{t("smtp.test.title")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {locked ? t("smtp.test.helpLocked") : t("smtp.test.help")}
        </p>
        <div className="row wrap" style={{ gap: 8 }}>
          <input type="email" style={{ maxWidth: 320 }} value={to} placeholder={t("smtp.test.placeholder")} onChange={(e) => setTo(e.target.value)} />
          <button onClick={() => void runTest()} disabled={test === "running" || !to.includes("@") || (!locked && !d.host.trim())}>
            {test === "running" ? t("smtp.test.sending") : t("smtp.test.send")}
          </button>
        </div>
        {test && test !== "running" && (
          <p className="small" style={{ marginBottom: 0, color: typeof test !== "string" && test.ok ? "var(--ok)" : "var(--danger)" }}>
            {typeof test === "string"
              ? test
              : test.ok
                ? t("smtp.test.ok", { to })
                : t("smtp.test.failed", { error: test.error ?? "" })}
          </p>
        )}
      </div>
    </div>
  );
}
