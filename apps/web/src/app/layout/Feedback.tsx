/**
 * "Geri bildirim gönder" (#207 §11): from the account menu or the help panel. A picture of the page is
 * taken before the dialog opens (shared/lib/screenshot.ts) and can be left out; the message, the page
 * pattern and the picture go to this server only, where system administrators read them.
 */
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { post } from "../../shared/api/client";
import { Dialog } from "../../shared/ui/Dialog";
import { showToast } from "../../shared/ui/Toast";
import { captureScreenshot } from "../../shared/lib/screenshot";
import { pagePattern } from "../../shared/lib/usage";

const EVENT = "sitekeep:feedback";
/** The server takes up to 2 MB; a larger picture is left out. */
const MAX_SCREENSHOT = 1_900_000;

export async function openFeedback() {
  // Menus close first, so the picture shows the page.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const shot = await captureScreenshot();
  window.dispatchEvent(new CustomEvent<string | null>(EVENT, { detail: shot && shot.length <= MAX_SCREENSHOT ? shot : null }));
}

function clientInfo(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\/(\d+)/.exec(ua)?.[0] ?? /Chrome\/(\d+)/.exec(ua)?.[0] ?? /Firefox\/(\d+)/.exec(ua)?.[0] ?? /Version\/(\d+).*Safari/.exec(ua)?.[0] ?? "";
  return `${browser.replace("/", " ")} · ${window.innerWidth}×${window.innerHeight}`.slice(0, 200);
}

export function FeedbackHost() {
  const [shot, setShot] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const onOpen = (e: Event) => setShot((e as CustomEvent<string | null>).detail);
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);
  return shot === undefined ? null : <FeedbackDialog screenshot={shot} onClose={() => setShot(undefined)} />;
}

function FeedbackDialog({ screenshot, onClose }: { screenshot: string | null; onClose(): void }) {
  const { t } = useTranslation("shell");
  const location = useLocation();
  const [message, setMessage] = useState("");
  const [picture, setPicture] = useState<string | null>(screenshot);
  const [attach, setAttach] = useState(!!screenshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await post("/feedback", {
        message: message.trim(),
        page: pagePattern(location.pathname),
        screenshot: attach ? picture : null,
        client: clientInfo(),
      });
      onClose();
      showToast({ message: t("feedback.sent") });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("feedback.title")} onClose={onClose}>
      <label htmlFor="feedback-message">{t("feedback.question")}</label>
      <textarea id="feedback-message" autoFocus maxLength={4000} rows={5} value={message} onChange={(e) => setMessage(e.target.value)} />
      {picture ? (
        <label className="check" style={{ marginTop: 12 }}>
          <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} data-testid="feedback-attach" />
          {t("feedback.attach")}
        </label>
      ) : (
        <p className="muted small">{t("feedback.noScreenshot")}</p>
      )}
      {picture && attach && <img className="feedback-shot" src={picture} alt={t("feedback.preview")} data-testid="feedback-preview" />}
      <div className="row" style={{ marginTop: 8 }}>
        <label className="small" style={{ margin: 0 }}>
          {picture ? t("feedback.replace") : t("feedback.pick")}{" "}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            style={{ width: "auto" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                const url = String(reader.result);
                if (url.length > MAX_SCREENSHOT) return setError(t("feedback.tooLarge"));
                setPicture(url);
                setAttach(true);
              };
              reader.readAsDataURL(file);
            }}
          />
        </label>
      </div>
      <p className="muted small">{t("feedback.privacy")}</p>
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          {t("feedback.cancel")}
        </button>
        <button type="button" className="primary" disabled={busy || !message.trim()} onClick={() => void send()}>
          {t("feedback.send")}
        </button>
      </div>
    </Dialog>
  );
}
