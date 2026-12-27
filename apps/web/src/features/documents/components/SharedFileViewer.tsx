/**
 * "Görüntüle" on the page behind an external link (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * a PDF, an office file through its PDF, or an image shown in the browser without downloading it. The
 * server hands out a single-use view address; the bytes are fetched once and rendered here (pdf.js), so
 * nothing is kept in the browser's cache. A preview still being made is checked again for a while; one
 * that cannot be shown says so and offers the download. Nothing here waits without an end.
 *
 * A model opens in a read-only 3D viewer and a drawing in a read-only 2D viewer (SharedModelViewer,
 * SharedDrawingViewer), each in its own lazy chunk so the share page stays small; they read the model's or the
 * drawing's viewer data through a short view session, never the original file.
 */
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shareLinkApi } from "../../../shared/api/api-share";
import { openPdfData, renderPage } from "../../../pdf/pdfjs";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

const SharedModelViewer = lazy(() => import("./SharedModelViewer"));
const SharedDrawingViewer = lazy(() => import("./SharedDrawingViewer"));

/** Pages rendered at most (the rest: download). */
export const VIEW_MAX_PAGES = 30;
/** Checks while the preview is being made: every 5 s for two minutes. */
const POLL_MS = 5_000;
const POLL_TRIES = 24;
/** One step (ask, fetch, open) that takes longer than this ends in the error message. */
const STEP_TIMEOUT_MS = 60_000;

type State =
  | { phase: "loading" }
  | { phase: "pending" }
  | { phase: "none"; watermark?: boolean }
  | { phase: "error"; message: string }
  | { phase: "pdf"; pages: string[]; total: number; done: boolean }
  | { phase: "image"; src: string }
  | { phase: "model"; url: string; viewsUrl?: string }
  | { phase: "drawing"; url: string; modelSpaceUrl?: string; wipeoutBelow?: string[] };

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), STEP_TIMEOUT_MS);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export function SharedFileViewer({
  token,
  password,
  item,
  onDownload,
  onClose,
}: {
  token: string;
  password?: string;
  item: { id: string; name: string };
  onDownload(): void;
  onClose(): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const [state, setState] = useState<State>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);

  useEffect(() => {
    let alive = true;
    let destroy: (() => Promise<void>) | undefined;
    let objectUrl: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const r = await withTimeout(shareLinkApi.preview(token, item.id, password));
        if (!alive) return;
        if (r.status === "pending") {
          setState({ phase: "pending" });
          if (tries.current++ < POLL_TRIES) timer = setTimeout(() => alive && setAttempt((a) => a + 1), POLL_MS);
          return;
        }
        if (r.status !== "ready" || !r.url) {
          setState({ phase: "none", watermark: r.reason === "watermark" });
          return;
        }
        // Models and drawings: the viewer fetches its data itself (a view session, not a single-use address).
        if (r.kind === "model") {
          setState({ phase: "model", url: r.url, viewsUrl: r.viewsUrl });
          return;
        }
        if (r.kind === "drawing") {
          setState({ phase: "drawing", url: r.url, modelSpaceUrl: r.modelSpaceUrl, wipeoutBelow: r.wipeoutBelow });
          return;
        }
        const bytes = await withTimeout(shareLinkApi.viewBytes(r.url));
        if (!alive) return;
        if (r.kind === "image") {
          objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart]));
          setState({ phase: "image", src: objectUrl });
          return;
        }
        const pdf = await withTimeout(openPdfData(bytes));
        destroy = pdf.destroy;
        const total = pdf.doc.numPages;
        const count = Math.min(total, VIEW_MAX_PAGES);
        const pages: string[] = [];
        setState({ phase: "pdf", pages: [], total, done: count === 0 });
        for (let n = 1; n <= count && alive; n++) {
          const page = await withTimeout(pdf.doc.getPage(n));
          const base = page.getViewport({ scale: 1 });
          const width = Math.min(1600, 900 * Math.min(window.devicePixelRatio || 1, 2));
          const canvas = await withTimeout(renderPage(page, width / base.width));
          page.cleanup();
          pages.push(canvas.toDataURL("image/jpeg", 0.85));
          if (alive) setState({ phase: "pdf", pages: [...pages], total, done: n === count });
        }
      } catch (e) {
        if (alive) setState({ phase: "error", message: (e as Error).message === "timeout" ? t("share.page.viewError") : (e as Error).message || t("share.page.viewError") });
      } finally {
        void destroy?.();
      }
    })();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, item.id, password, attempt]);

  const failed = (message: string) => setState({ phase: "error", message: message ? `${t("share.page.viewError")} (${message})` : t("share.page.viewError") });

  const download = (
    <button className="primary small" onClick={onDownload}>
      {t("common:actions.download")}
    </button>
  );

  return (
    <Dialog title={item.name} onClose={onClose} wide>
      <div className="share-viewer" data-testid="share-viewer" data-phase={state.phase}>
        {state.phase === "loading" && <LoadingIndicator compact />}
        {state.phase === "pending" && (
          <div className="stack share-viewer-note" data-testid="share-viewer-pending">
            <p>{t("share.page.viewPreparing")}</p>
            <div className="row">
              <button
                className="small"
                onClick={() => {
                  tries.current = 0;
                  setState({ phase: "loading" });
                  setAttempt((a) => a + 1);
                }}
              >
                {t("share.page.retry")}
              </button>
              {download}
            </div>
          </div>
        )}
        {state.phase === "none" && (
          <div className="stack share-viewer-note" data-testid="share-viewer-none">
            <p>{state.watermark ? t("share.page.viewWatermark") : t("share.page.viewNone")}</p>
            <div className="row">{download}</div>
          </div>
        )}
        {state.phase === "error" && (
          <div className="stack share-viewer-note">
            <p className="error" role="alert">
              {state.message}
            </p>
            <div className="row">{download}</div>
          </div>
        )}
        {(state.phase === "model" || state.phase === "drawing") && (
          <Suspense fallback={<LoadingIndicator compact />}>
            {state.phase === "model" ? (
              <SharedModelViewer url={state.url} viewsUrl={state.viewsUrl} name={item.name} onError={failed} />
            ) : (
              <SharedDrawingViewer url={state.url} modelSpaceUrl={state.modelSpaceUrl} wipeoutBelow={state.wipeoutBelow} onError={failed} />
            )}
          </Suspense>
        )}
        {state.phase === "image" && <img className="share-viewer-image" src={state.src} alt={item.name} data-testid="share-viewer-image" />}
        {state.phase === "pdf" && (
          <div className="share-viewer-pages" data-testid="share-viewer-pages">
            {state.pages.map((src, i) => (
              <img key={i} src={src} alt={`${i + 1}`} className="share-viewer-page" data-testid="share-viewer-page" />
            ))}
            {!state.done && <LoadingIndicator compact />}
            {state.done && state.total > VIEW_MAX_PAGES && <p className="muted small">{t("share.page.viewPages", { count: VIEW_MAX_PAGES })}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
