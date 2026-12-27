/**
 * The page behind an external link (docs/features/DOCUMENT_SHARING.md): /share#<token>. The token stays in the
 * fragment, so it is never sent to the server in an address or leaves in a Referer header. No account is needed:
 * the page asks for the password when the link has one, then lists the files, shows PDFs, office files (through
 * their PDF), images, models (3D) and drawings (2D) in the browser ("Görüntüle") and downloads them. Each row has
 * a small picture the server drew (SharedItemThumbnail.tsx), loaded as it scrolls into view.
 */
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { shareViewKind } from "@sitekeep/shared";
import { formatDate, formatSize } from "../../../shared/api/api";
import { shareLinkApi, ShareError, type PublicShareDto } from "../../../shared/api/api-share";
import { BrandMark, BrandName } from "../../../shared/ui/BrandMark";
import { Icon } from "../../../shared/ui/Icon";
import { LanguageSwitcher } from "../../../app/layout/LanguageSwitcher";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { SharedFileViewer } from "../components/SharedFileViewer";
import { SharedItemThumbnail } from "../components/SharedItemThumbnail";
// The row layout (.share-item-name, .share-item-thumb) lives here; the page behind a link is opened on its own,
// so it must load it itself rather than rely on the Documents page having loaded it first.
import "../docs-polish.css";
import "./share-page.css";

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
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null);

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
        <span className="share-page-brand">
          <BrandMark size={26} />
          <BrandName />
        </span>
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
            <div className="share-page-intro">
              <p className="muted small">
                {t("share.page.from", { sender: info.sender ?? "", project: info.project ?? "" })}
              </p>
              <h1>{info.title}</h1>
              {info.message && <p className="share-page-message">{info.message}</p>}
            </div>
            <table className="phone-cards share-items" data-testid="share-items">
              <thead>
                <tr>
                  <th>{t("common:fields.file")}</th>
                  <th className="share-item-size">{t("common:fields.size")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {info.items?.map((i) => (
                  <tr key={i.id}>
                    <td className="pc-title">
                      <span className="share-item-name">
                        <SharedItemThumbnail token={token} password={unlocked} itemId={i.id} name={i.name} />
                        <span className="share-item-label">
                          <span className="share-item-file">{i.name}</span>
                          <span className="share-item-version">V{i.version}</span>
                        </span>
                      </span>
                    </td>
                    <td data-label={t("common:fields.size")} className="muted share-item-size">
                      {formatSize(i.size)}
                    </td>
                    <td className="share-item-actions pc-actions">
                      {(i.view !== undefined ? i.view : shareViewKind(i.name)) && (
                        <button data-testid="share-view" onClick={() => setViewing({ id: i.id, name: i.name })}>
                          <Icon name="eye" size={15} />
                          {t("share.page.view")}
                        </button>
                      )}
                      <button className="primary" disabled={downloading === i.id} onClick={() => void download(i.id)}>
                        <Icon name="download" size={15} />
                        {t("common:actions.download")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="share-page-expiry muted small">
              <Icon name="clock" size={14} />
              {t("share.page.expires", { date: formatDate(info.expiresAt!) })}
            </p>
          </div>
        )}
      </main>
      {viewing && (
        <SharedFileViewer
          token={token}
          password={unlocked}
          item={viewing}
          onDownload={() => void download(viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
