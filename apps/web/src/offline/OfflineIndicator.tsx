import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { SyncResult } from "./queue";
import { useOfflineQueue, useOnline } from "./useOfflineQueue";

/**
 * Top bar: "Çevrimdışı" while there is no connection and the number of writes waiting to be sent;
 * a click opens the sync screen. A short notice after a sync that sent, failed or hit a conflict.
 * Nothing shows while online with an empty queue.
 */
export function OfflineIndicator() {
  const { t } = useTranslation("shell");
  const online = useOnline();
  const items = useOfflineQueue();
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let timer = 0;
    const onSynced = (e: Event) => {
      const r = (e as CustomEvent<SyncResult>).detail;
      const text = r.conflicts
        ? t("offline.notice.conflicts", { count: r.conflicts })
        : r.failed
          ? t("offline.notice.failed", { count: r.failed })
          : t("offline.notice.sent", { count: r.sent });
      setNotice(text);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setNotice(null), 8000);
    };
    window.addEventListener("sitekeep:offline-synced", onSynced);
    return () => {
      window.removeEventListener("sitekeep:offline-synced", onSynced);
      window.clearTimeout(timer);
    };
  }, [t]);

  const waiting = items.length;
  const attention = items.some((i) => i.status !== "pending");
  if (online && !waiting && !notice) return null;
  const label = !online ? t("offline.badge.offline") : attention ? t("offline.badge.attention") : t("offline.badge.syncing");
  return (
    <>
      <Link
        to="/sync"
        className={`topbar-link offline-badge${online ? "" : " is-offline"}${attention ? " needs-attention" : ""}`}
        title={t("offline.badge.title", { count: waiting })}
        aria-label={`${label}${waiting ? ` (${waiting})` : ""}`}
        data-testid="offline-indicator"
      >
        <span className="offline-dot" aria-hidden="true" />
        <span>{label}</span>
        {waiting > 0 && <span className="offline-count">{waiting}</span>}
      </Link>
      {notice && (
        <span className="offline-notice" role="status">
          {notice}
        </span>
      )}
    </>
  );
}
