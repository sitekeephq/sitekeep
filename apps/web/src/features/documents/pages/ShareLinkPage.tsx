/**
 * The page behind an external link (docs/features/DOCUMENT_SHARING.md): /share#<token>. The token stays in the
 * fragment, so it is never sent to the server in an address or leaves in a Referer header. No account is needed:
 * the page asks for the password when the link has one, then lists the files and downloads them.
 */
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { formatDate, formatSize } from "../../../shared/api/api";
import { shareLinkApi, ShareError, type PublicShareDto } from "../../../shared/api/api-share";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { LanguageSwitcher } from "../../../app/layout/LanguageSwitcher";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

function tokenFromHash(hash: string): string {
  return hash.replace(/^#/, "").trim();
}

export function ShareLinkPage() {
  const { t } = useTranslation(["documents", "common"]);
  const [token] = useState(() => tokenFromHash(window.location.hash));
  const [info, setInfo] = useState<PublicShareDto | null>(null);
  const [password, setPassword] = useState("");
  const [unlocked, setUnlocked] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);

  async function open(pw?: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await shareLinkApi.open(token, pw);
      setInfo(r);
      if (!r.passwordRequired) setUnlocked(pw);
    } catch (e) {
      // A wrong password keeps the form; anything else (unknown, expired, revoked, too many tries) ends here.
      setError((e as Error).message);
      if (!(e instanceof ShareError && e.status === 401)) setInfo(null);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!token) {
      setError(t("share.page.noToken"));
      return;
    }
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    void open(password);
  }

  async function download(itemId: string) {
    setDownloading(itemId);
    setError(null);
    try {
      const { url } = await shareLinkApi.ticket(token, itemId, unlocked);
      window.location.href = url;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTimeout(() => setDownloading(null), 800);
    }
  }

  return (
    <div className="share-page">
      <header className="share-page-head">
        <BrandMark />
        <div className="spacer" />
        <LanguageSwitcher signedIn={false} variant="plain" />
      </header>
      <main className="share-page-card card" data-testid="share-page">
        {!info && !error && <LoadingIndicator compact />}
        {error && <p className="error" role="alert" data-testid="share-error">{error}</p>}
        {info?.passwordRequired && (
          <form onSubmit={submit} className="stack">
            <h1>{t("share.page.protectedTitle")}</h1>
            <p className="muted">{t("share.page.protectedHint")}</p>
            <label htmlFor="share-open-password">{t("share.page.password")}</label>
            <input id="share-open-password" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            <button className="primary" disabled={busy || !password}>
              {t("share.page.open")}
            </button>
          </form>
        )}
        {info && !info.passwordRequired && (
          <div className="stack">
            <p className="muted small">
              {t("share.page.from", { sender: info.sender ?? "", project: info.project ?? "" })}
            </p>
            <h1>{info.title}</h1>
            {info.message && <p style={{ whiteSpace: "pre-wrap" }}>{info.message}</p>}
            <table className="phone-cards" data-testid="share-items">
              <thead>
                <tr>
                  <th>{t("common:fields.file")}</th>
                  <th>{t("common:fields.size")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {info.items?.map((i) => (
                  <tr key={i.id}>
                    <td className="mono pc-title">
                      {i.name} <span className="muted small">V{i.version}</span>
                    </td>
                    <td data-label={t("common:fields.size")} className="muted">
                      {formatSize(i.size)}
                    </td>
                    <td>
                      <button className="primary small" disabled={downloading === i.id} onClick={() => void download(i.id)}>
                        {t("common:actions.download")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">{t("share.page.expires", { date: formatDate(info.expiresAt!) })}</p>
          </div>
        )}
      </main>
    </div>
  );
}
