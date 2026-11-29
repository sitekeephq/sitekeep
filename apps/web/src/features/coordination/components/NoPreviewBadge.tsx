import { useTranslation } from "react-i18next";
import type { ModelNoPreviewReason } from "@sitekeep/shared";

/** "No preview" badge for a model the viewer cannot show; the tooltip says why. Renders nothing when it can. */
export function NoPreviewBadge({ reason }: { reason: ModelNoPreviewReason | null | undefined }) {
  const { t } = useTranslation("coordination");
  if (!reason) return null;
  const why = t(`noPreview.reasons.${reason}`);
  return (
    <span className="badge warn" title={why} aria-label={`${t("noPreview.label")}: ${why}`} data-testid="no-preview-badge" data-reason={reason}>
      {t("noPreview.label")}
    </span>
  );
}
