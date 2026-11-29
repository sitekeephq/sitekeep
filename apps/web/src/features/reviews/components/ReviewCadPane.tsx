/**
 * A DWG / DXF file in a pane of the review page (#207): the drawing viewer of /open/:vid (#260,
 * viewers/cad/CadGate.tsx) inside the pane. It reads the version's previews, so it needs view
 * rights on the file; without them (or while the drawing is still being prepared) the pane says so
 * and links to the full viewer.
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { PreviewKind, VersionPreviewDto } from "@sitekeep/shared";
import { viewersApi } from "../../../shared/api/api-viewers";
import "../../../viewers/viewers.css";

const CadGate = lazy(() => import("../../../viewers/cad/CadGate"));

export default function ReviewCadPane({ projectId, versionId }: { projectId: string; versionId: string }) {
  const { t } = useTranslation(["reviews", "viewers"]);
  const [info, setInfo] = useState<VersionPreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    viewersApi.preview(projectId, versionId).then(
      (d) => alive && setInfo(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [projectId, versionId, tick]);

  const dxf = info?.previews.find((p) => p.kind === "dxf");
  const pending = (s?: string) => s === "pending" || s === "processing";
  const busy = dxf ? pending(dxf.status) : !!info?.previews.some((p) => pending(p.status));
  // Poll while the server prepares the drawing, as /open does.
  useEffect(() => {
    if (!info || !busy) return;
    const timer = setTimeout(() => setTick((n) => n + 1), 2000);
    return () => clearTimeout(timer);
  }, [info, busy]);

  const openLink = (
    <Link className="small" to={`/projects/${projectId}/open/${versionId}`} target="_blank" rel="noopener">
      {t("reviews:workspace.openViewer")}
    </Link>
  );

  if (error || (info && !busy && dxf?.status !== "ready")) {
    return (
      <div className="review-ws-cad-note">
        <p className="muted small">{error ?? t("reviews:workspace.cadUnavailable")}</p>
        {openLink}
      </div>
    );
  }
  if (!info || busy) {
    return (
      <div className="review-ws-cad-note">
        <p className="muted small">
          <span className="vw-spin" />
          {t("viewers:open.loading")}
        </p>
        {openLink}
      </div>
    );
  }
  const request = async (kind: PreviewKind) => {
    try {
      setInfo(await viewersApi.requestPreview(projectId, versionId, kind));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="review-ws-cad" data-testid="review-cad">
      <div className="row" style={{ justifyContent: "flex-end" }}>
        {openLink}
      </div>
      <div className="vw">
        <div className="vw-body">
          <Suspense fallback={<div className="vw-center muted">{t("viewers:open.loading")}</div>}>
            <CadGate projectId={projectId} info={info} onRequest={(k) => void request(k)} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
