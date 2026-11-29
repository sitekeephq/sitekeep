/**
 * "Eşitleme" (/sync): the writes made on this device without a connection — waiting, failed, or in
 * conflict with a change made on the server meanwhile — and the app's offline state. Opened from the
 * top bar indicator (OfflineIndicator).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatDate } from "../shared/lib/format";
import { useAsk } from "../shared/ui/Ask";
import { clearQueue, discardWrite, queueEnabled, resolveConflict, retryWrite, syncQueue, type QueuedWrite } from "./queue";
import { useOfflineQueue, useOnline } from "./useOfflineQueue";

const KIND_KEYS = {
  "issue.create": "offline.kinds.issue_create",
  "issue.update": "offline.kinds.issue_update",
  "issue.comment": "offline.kinds.issue_comment",
  "issue.photo": "offline.kinds.issue_photo",
  "form.update": "offline.kinds.form_update",
  "form.submit": "offline.kinds.form_submit",
  "form.photo": "offline.kinds.form_photo",
} as const;

const STATUS_KEYS = { pending: "offline.status.pending", error: "offline.status.error", conflict: "offline.status.conflict" } as const;

function useKindLabel(): (kind: string) => string {
  const { t } = useTranslation("shell");
  return (kind) => (kind in KIND_KEYS ? t(KIND_KEYS[kind as keyof typeof KIND_KEYS]) : kind);
}

/** Where the record lives (issues or forms of the project); null when unknown. */
function recordLink(w: QueuedWrite): string | null {
  const m = /^\/projects\/([^/]+)\/(issues|forms)(?:\/([^/]+))?/.exec(w.url);
  if (!m) return null;
  return `/projects/${m[1]}/${m[2]}${m[3] ? `/${m[3]}` : ""}`;
}

function ConflictBox({ w, busy, onChoose }: { w: QueuedWrite; busy: boolean; onChoose(choice: "mine" | "theirs"): void }) {
  const { t } = useTranslation("shell");
  const server = (w.conflict ?? {}) as { title?: string; status?: string; updatedAt?: string };
  return (
    <div className="offline-conflict" role="alert">
      <p>
        <strong>{t("offline.conflict.title")}</strong> {t("offline.conflict.body")}
      </p>
      {(server.title || server.updatedAt) && (
        <p className="muted small">
          {t("offline.conflict.server", { title: server.title ?? "—", time: server.updatedAt ? formatDate(server.updatedAt) : "—" })}
        </p>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" disabled={busy} onClick={() => onChoose("theirs")}>
          {t("offline.conflict.theirs")}
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => onChoose("mine")}>
          {t("offline.conflict.mine")}
        </button>
      </div>
    </div>
  );
}

export function SyncPage() {
  const { t } = useTranslation(["shell", "common"]);
  const ask = useAsk();
  const kindLabel = useKindLabel();
  const online = useOnline();
  const items = useOfflineQueue();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendNow() {
    await act(async () => {
      const r = await syncQueue();
      if (r.offline) setMessage(t("offline.page.stillOffline"));
    });
  }

  async function discard(w: QueuedWrite) {
    const ok = await ask.confirm({
      title: t("offline.page.discardTitle"),
      message: t("offline.page.discardMessage", { what: w.label || kindLabel(w.kind) }),
      confirmLabel: t("offline.page.discard"),
      danger: true,
    });
    if (ok) await act(() => discardWrite(w.id));
  }

  async function discardAll() {
    const ok = await ask.confirm({
      title: t("offline.page.discardAllTitle"),
      message: t("offline.page.discardAllMessage", { count: items.length }),
      confirmLabel: t("offline.page.discardAll"),
      danger: true,
    });
    if (ok) await act(() => clearQueue());
  }

  return (
    <div className="page sync-page">
      <div className="page-header">
        <div>
          <h1>{t("offline.page.title")}</h1>
          <p className="muted">{online ? t("offline.page.online") : t("offline.page.offline")}</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {items.length > 0 && (
            <button type="button" className="danger" disabled={busy} onClick={() => void discardAll()}>
              {t("offline.page.discardAll")}
            </button>
          )}
          <button type="button" className="primary" disabled={busy || !online || !items.some((i) => i.status === "pending")} onClick={() => void sendNow()}>
            {t("offline.page.sendNow")}
          </button>
        </div>
      </div>
      {!queueEnabled() && <p className="muted">{t("offline.page.disabled")}</p>}
      {message && (
        <p className="small error" role="alert">
          {message}
        </p>
      )}
      {items.length === 0 ? (
        <div className="card empty-state">
          <p>{t("offline.page.empty")}</p>
          <p className="muted small">{t("offline.page.emptyHint")}</p>
        </div>
      ) : (
        <ul className="sync-list">
          {items.map((w) => {
            const link = recordLink(w);
            return (
              <li key={w.id} className={`card sync-item is-${w.status}`} data-testid="sync-item">
                <div className="row wrap" style={{ gap: 8, alignItems: "baseline" }}>
                  <span className={`badge${w.status === "pending" ? "" : w.status === "conflict" ? " warn" : " danger"}`}>{t(STATUS_KEYS[w.status])}</span>
                  <strong>{kindLabel(w.kind)}</strong>
                  {w.label && <span>{w.label}</span>}
                  <span className="spacer" />
                  <span className="muted small" title={formatDate(w.createdAt)}>
                    {formatDate(w.createdAt)}
                  </span>
                </div>
                {w.body.kind === "form" && w.body.entries.some((e) => typeof e.value !== "string") && (
                  <p className="muted small">{t("offline.page.withPhoto")}</p>
                )}
                {w.status === "error" && w.lastError && <p className="small error">{w.lastError}</p>}
                {w.status === "conflict" ? (
                  <ConflictBox w={w} busy={busy} onChoose={(choice) => void act(() => resolveConflict(w.id, choice))} />
                ) : (
                  <div className="row wrap" style={{ gap: 8 }}>
                    {link && <Link to={link}>{t("offline.page.open")}</Link>}
                    <span className="spacer" />
                    {w.status === "error" && (
                      <button type="button" className="small" disabled={busy || !online} onClick={() => void act(() => retryWrite(w.id))}>
                        {t("offline.page.retry")}
                      </button>
                    )}
                    <button type="button" className="small ghost" disabled={busy} onClick={() => void discard(w)}>
                      {t("offline.page.discard")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
