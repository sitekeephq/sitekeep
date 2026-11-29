/**
 * Preview of the sheet an issue sits on: the page rendered with pdf.js and the issue's markup
 * (pin, cloud …) drawn on it. Click opens the PDF viewer at the markup.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { MarkupShape } from "@sitekeep/shared";
import type { PageViewport } from "pdfjs-dist";
import { api } from "../../../shared/api/api";
import { viewersApi } from "../../../shared/api/api-viewers";
import { openPdf, renderPage } from "../../../pdf/pdfjs";
import { ShapeSvg, type Projection, type Px } from "../../../pdf/shapes";

const WIDTH = 320;

export function SheetPreview({
  projectId,
  versionId,
  page,
  markupId,
  fileName,
}: {
  projectId: string;
  versionId: string;
  page: number;
  markupId: string;
  fileName: string;
}) {
  const { t } = useTranslation(["coordination"]);
  const [image, setImage] = useState<string | null>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [shapes, setShapes] = useState<MarkupShape[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let destroy: (() => Promise<void>) | undefined;
    (async () => {
      try {
        const [markups, pdf] = await Promise.all([api.markups(projectId, versionId), openPdf(viewersApi.pdfUrl(projectId, versionId))]);
        destroy = pdf.destroy;
        const p = await pdf.doc.getPage(Math.min(page, pdf.doc.numPages));
        const base = p.getViewport({ scale: 1 });
        const scale = WIDTH / base.width;
        const canvas = await renderPage(p, scale);
        if (!alive) return;
        setViewport(p.getViewport({ scale }));
        setImage(canvas.toDataURL("image/jpeg", 0.8));
        setShapes(markups.find((m) => m.id === markupId)?.shapes ?? []);
      } catch {
        if (alive) setFailed(true);
      } finally {
        void destroy?.();
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, versionId, page, markupId]);

  const pr: Projection | null = useMemo(
    () =>
      viewport && {
        scale: viewport.scale,
        toPx: (p) => viewport.convertToViewportPoint(p[0], p[1]) as Px,
        toPdf: (p) => viewport.convertToPdfPoint(p[0], p[1]) as [number, number],
      },
    [viewport],
  );

  if (failed) return <p className="muted small">{t("sheetPreview.unavailable")}</p>;
  if (!image || !viewport || !pr) return <div className="skeleton" style={{ width: WIDTH, height: 200, maxWidth: "100%" }} aria-busy="true" />;
  return (
    <Link
      to={`/projects/${projectId}/open/${versionId}?page=${page}&markup=${markupId}`}
      title={fileName}
      data-testid="issue-sheet-preview"
      style={{ display: "block", position: "relative", width: Math.floor(viewport.width), maxWidth: "100%", marginTop: 6 }}
    >
      <img src={image} alt={t("sheetPreview.alt", { file: fileName, page })} style={{ width: "100%", display: "block", borderRadius: 6, border: "1px solid var(--border)" }} />
      <svg
        viewBox={`0 0 ${Math.floor(viewport.width)} ${Math.floor(viewport.height)}`}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
      >
        {shapes.map((s, i) => (
          <ShapeSvg key={i} shape={s} pr={pr} />
        ))}
      </svg>
    </Link>
  );
}
