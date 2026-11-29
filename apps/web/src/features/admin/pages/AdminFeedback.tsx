/**
 * Yönetim → Geri Bildirim (#207 §11): messages sent with "Geri bildirim gönder" (with their screenshots)
 * and the usage count per page when Gizlilik Merkezi → Kullanım Ölçümü is on.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import type { FeedbackDto, UsageReportDto } from "@sitekeep/shared";
import { del, get, patch } from "../../../shared/api/client";
import { useLoad } from "../../../app/context/project";
import { formatDate, formatNumber, formatPercent } from "../../../shared/lib/format";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { Dialog } from "../../../shared/ui/Dialog";
import { EmptyState } from "../../../shared/ui/EmptyState";

export function AdminFeedbackSection() {
  const { t } = useTranslation("admin");
  const [params] = useSearchParams();
  const { data: items, error, reload } = useLoad(() => get<FeedbackDto[]>("/admin/feedback"), []);
  const [days, setDays] = useState(30);
  const { data: usage } = useLoad(() => get<UsageReportDto>(`/admin/usage?days=${days}`), [days]);
  const [shot, setShot] = useState<string | null>(null);
  const focus = params.get("id");

  async function setStatus(id: string, status: FeedbackDto["status"]) {
    await patch(`/admin/feedback/${id}`, { status });
    reload();
  }

  return (
    <div className="stack">
      <div className="card stack">
        <h2 style={{ margin: 0 }}>{t("feedback.title")}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {t("feedback.description")}
        </p>
        {error && <p className="error">{error}</p>}
        {!items && !error && <LoadingIndicator compact />}
        {items?.length === 0 && <EmptyState text={t("feedback.empty")} />}
        {!!items?.length && (
          <table data-testid="feedback-list">
            <thead>
              <tr>
                <th>{t("feedback.columns.date")}</th>
                <th>{t("feedback.columns.user")}</th>
                <th>{t("feedback.columns.page")}</th>
                <th>{t("feedback.columns.message")}</th>
                <th>{t("feedback.columns.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((f) => (
                <tr key={f.id} className={f.id === focus ? "selected" : undefined}>
                  <td className="muted small">{formatDate(f.createdAt)}</td>
                  <td>
                    {f.userName ?? "—"}
                    {f.userEmail && <div className="muted small">{f.userEmail}</div>}
                  </td>
                  <td className="mono small">{f.page}</td>
                  <td style={{ whiteSpace: "pre-wrap", maxWidth: 420 }}>
                    {f.message}
                    {f.client && <div className="muted small">{f.client}</div>}
                  </td>
                  <td>
                    <select value={f.status} aria-label={t("feedback.columns.status")} onChange={(e) => void setStatus(f.id, e.target.value as FeedbackDto["status"])}>
                      {(["new", "read", "done"] as const).map((s) => (
                        <option key={s} value={s}>
                          {t(`feedback.status.${s}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <div className="row">
                      {f.hasScreenshot && (
                        <button type="button" className="small" onClick={() => setShot(f.id)}>
                          {t("feedback.screenshot")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="small danger"
                        onClick={() => void del(`/admin/feedback/${f.id}`).then(reload)}
                      >
                        {t("feedback.delete")}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card stack">
        <div className="row">
          <h2 style={{ margin: 0 }}>{t("usage.title")}</h2>
          <div className="spacer" />
          <select value={days} style={{ width: "auto" }} aria-label={t("usage.period")} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 30, 90].map((d) => (
              <option key={d} value={d}>
                {t("usage.days", { count: d })}
              </option>
            ))}
          </select>
        </div>
        {usage && !usage.on && <p className="notice small">{t("usage.off")}</p>}
        {usage && usage.pages.length === 0 && usage.on && <p className="muted">{t("usage.empty")}</p>}
        {!!usage?.pages.length && (
          <table data-testid="usage-list">
            <thead>
              <tr>
                <th>{t("usage.columns.page")}</th>
                <th style={{ textAlign: "right" }}>{t("usage.columns.views")}</th>
                <th style={{ textAlign: "right" }}>{t("usage.columns.exits")}</th>
                <th style={{ textAlign: "right" }}>{t("usage.columns.exitRate")}</th>
              </tr>
            </thead>
            <tbody>
              {usage.pages.map((p) => (
                <tr key={p.page}>
                  <td className="mono small">{p.page}</td>
                  <td style={{ textAlign: "right" }}>{formatNumber(p.views)}</td>
                  <td style={{ textAlign: "right" }}>{formatNumber(p.exits)}</td>
                  <td style={{ textAlign: "right" }}>{p.views ? formatPercent(p.exits / p.views) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {t("usage.note")}
        </p>
      </div>
      {shot && (
        <Dialog title={t("feedback.screenshot")} onClose={() => setShot(null)} wide>
          <img src={`/api/v1/admin/feedback/${shot}/screenshot`} alt={t("feedback.screenshot")} style={{ maxWidth: "100%" }} />
        </Dialog>
      )}
    </div>
  );
}
