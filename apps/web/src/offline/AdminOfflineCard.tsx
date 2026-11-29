/**
 * Administration → Privacy: offline mode (installable app, offline queue; offline/register.ts).
 * Turned off, every browser removes the service worker, its caches and the queued writes the next
 * time a user signs in or reloads.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLoad } from "../app/context/project";
import { get, put } from "../shared/api/client";

type OfflineSettings = { enabled: boolean };

export function AdminOfflineCard() {
  const { t } = useTranslation("admin");
  const { data, error, setData } = useLoad(() => get<OfflineSettings>("/offline/settings"), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <p className="error">{error}</p>;
  if (!data) return null;

  async function toggle(enabled: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      setData(await put<OfflineSettings>("/admin/settings/offline", { enabled }));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack" data-testid="admin-offline">
      <h2 style={{ margin: 0 }}>{t("privacy.offline.title")}</h2>
      <p className="muted small" style={{ margin: 0 }}>
        {t("privacy.offline.description")}
      </p>
      <label className="check">
        <input type="checkbox" checked={data.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} /> {t("privacy.offline.enabled")}
      </label>
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}
