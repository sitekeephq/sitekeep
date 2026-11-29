/**
 * External sends of a Works transmittal record (#207): the links sent to people without an account
 * from Documents ("Dış alıcılara gönder") and filed under this record, with "seen" and "downloaded"
 * per recipient. Nothing is shown when there are none (or they cannot be loaded).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatDate } from "../../../shared/api/api";
import { shareApi, type ShareLinkDto } from "../../../shared/api/api-share";

export function WorkExternalSends({ projectId, workId }: { projectId: string; workId: string }) {
  const { t } = useTranslation(["works", "documents"]);
  const [links, setLinks] = useState<ShareLinkDto[] | null>(null);
  useEffect(() => {
    let alive = true;
    shareApi.listForWork(projectId, workId).then(
      (l) => alive && setLinks(l),
      () => alive && setLinks([]),
    );
    return () => {
      alive = false;
    };
  }, [projectId, workId]);
  if (!links?.length) return null;
  return (
    <div style={{ marginTop: 12 }} data-testid="work-external-sends">
      <h3>{t("works:detail.externalSends.title")}</h3>
      {links.map((l) => (
        <div key={l.id} className="small row wrap" style={{ gap: 6 }}>
          <strong>{l.recipientName ?? l.title}</strong>
          {l.recipientEmail && <span className="muted">{l.recipientEmail}</span>}
          <span className={`badge ${l.status === "active" ? "ok" : "warn"}`}>{t(`documents:share.status.${l.status}`)}</span>
          <span className="muted">
            {l.seenCount ? t("documents:share.seenAt", { date: formatDate(l.lastSeenAt!), count: l.seenCount }) : t("documents:share.notSeen")}
            {" · "}
            {l.downloadCount ? t("documents:share.downloadedAt", { date: formatDate(l.lastDownloadAt!), count: l.downloadCount }) : t("documents:share.notDownloaded")}
          </span>
        </div>
      ))}
    </div>
  );
}
