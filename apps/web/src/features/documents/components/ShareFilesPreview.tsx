/**
 * The files of a new external link, small, in the share dialog (docs/features/DOCUMENT_SHARING.md): so the
 * sender sees they picked the right file before sending it. The first page of a PDF, of an office file
 * (its PDF, when the converter made one; asked for when it can be made) and the image itself, rendered in
 * the browser with pdf.js, two at a time; models and drawings show the picture the server drew of them
 * (FileThumbnail.tsx); anything else, or while there is none, shows its file type. Only the first few
 * files; the rest are counted.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileThumbnailKind, shareViewKind, splitExtension } from "@sitekeep/shared";
import { openPdf, renderPage } from "../../../pdf/pdfjs";
import { viewersApi } from "../../../shared/api/api-viewers";
import { FileTypeIcon } from "../../../shared/ui/Icon";
import { useServerThumbnail } from "./FileThumbnail";

/** Cards shown; more files are counted ("+3"). */
export const PREVIEW_CARDS = 6;
const THUMB_WIDTH = 96;
const TIMEOUT_MS = 25_000;
/** While an office PDF is being made: check every 4 s, for a minute. */
const POLL_MS = 4_000;
const POLL_TRIES = 15;

let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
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

async function firstPage(url: string): Promise<string> {
  return slot(() =>
    withTimeout(
      (async () => {
        const pdf = await openPdf(url);
        try {
          const page = await pdf.doc.getPage(1);
          const base = page.getViewport({ scale: 1 });
          const canvas = await renderPage(page, (THUMB_WIDTH * Math.min(window.devicePixelRatio || 1, 2)) / base.width);
          page.cleanup();
          return canvas.toDataURL("image/jpeg", 0.8);
        } finally {
          void pdf.destroy();
        }
      })(),
    ),
  );
}

type Thumb = { state: "loading" } | { state: "image"; src: string } | { state: "preparing" } | { state: "icon" };

function FileThumb({ projectId, versionId, name }: { projectId: string; versionId: string; name: string }) {
  const { t } = useTranslation("documents");
  const kind = shareViewKind(name);
  const ext = splitExtension(name).extension;
  const [thumb, setThumb] = useState<Thumb>(() =>
    kind === "image" ? { state: "image", src: viewersApi.mediaUrl(projectId, versionId) } : kind ? { state: "loading" } : { state: "icon" },
  );

  useEffect(() => {
    if (kind !== "pdf" && kind !== "office") return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const show = () =>
      firstPage(viewersApi.pdfUrl(projectId, versionId)).then(
        (src) => alive && setThumb({ state: "image", src }),
        () => alive && setThumb({ state: "icon" }),
      );
    if (kind === "pdf") {
      void show();
    } else {
      // An office file: its PDF when ready; asked for once when the converter can make it; otherwise the type.
      const check = async (requested: boolean) => {
        try {
          let info = await withTimeout(viewersApi.preview(projectId, versionId));
          let pdf = info.previews.find((p) => p.kind === "pdf");
          if (!requested && info.pdfConverter && info.canRequest.includes("pdf") && (!pdf || pdf.status === "unavailable")) {
            info = await withTimeout(viewersApi.requestPreview(projectId, versionId, "pdf"));
            pdf = info.previews.find((p) => p.kind === "pdf");
            requested = true;
          }
          if (!alive) return;
          if (pdf?.status === "ready") return void show();
          if ((pdf?.status === "pending" || pdf?.status === "processing") && tries++ < POLL_TRIES) {
            setThumb({ state: "preparing" });
            timer = setTimeout(() => void check(true), POLL_MS);
            return;
          }
          setThumb({ state: "icon" });
        } catch {
          if (alive) setThumb({ state: "icon" });
        }
      };
      void check(false);
    }
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, versionId, kind]);

  // Models and drawings: the server's picture (none of the states above apply to them).
  const server = useServerThumbnail(projectId, versionId, name);
  const drawn = fileThumbnailKind(name);
  if (drawn) {
    const state = server.state === "none" ? "icon" : server.state;
    return (
      <div className="share-preview-card" title={name} data-testid="share-preview-card" data-state={state}>
        <div className="share-preview-thumb">
          {server.state === "image" ? (
            <img className={`share-preview-drawn share-preview-${drawn}`} src={server.src} alt="" />
          ) : server.state === "loading" ? (
            <span className="skeleton share-preview-skeleton" aria-busy="true" />
          ) : (
            <span className="share-preview-icon">
              <FileTypeIcon ext={ext} />
              {server.state === "preparing" && <span className="muted small">{t("share.preview.preparing")}</span>}
            </span>
          )}
        </div>
        <span className="share-preview-name small">{name}</span>
      </div>
    );
  }

  return (
    <div className="share-preview-card" title={name} data-testid="share-preview-card" data-state={thumb.state}>
      <div className="share-preview-thumb">
        {thumb.state === "image" ? (
          <img src={thumb.src} alt="" onError={() => setThumb({ state: "icon" })} />
        ) : thumb.state === "loading" ? (
          <span className="skeleton share-preview-skeleton" aria-busy="true" />
        ) : (
          <span className="share-preview-icon">
            <FileTypeIcon ext={ext} />
            {thumb.state === "preparing" && <span className="muted small">{t("share.preview.preparing")}</span>}
          </span>
        )}
      </div>
      <span className="share-preview-name small">{name}</span>
    </div>
  );
}

export function ShareFilesPreview({ projectId, files }: { projectId: string; files: { id: string; name: string; versionId: string }[] }) {
  const { t } = useTranslation("documents");
  const shown = files.slice(0, PREVIEW_CARDS);
  const more = files.length - shown.length;
  return (
    <div className="share-preview-strip" role="group" aria-label={t("share.preview.label")} data-testid="share-preview">
      {shown.map((f) => (
        <FileThumb key={f.versionId} projectId={projectId} versionId={f.versionId} name={f.name} />
      ))}
      {more > 0 && (
        <div className="share-preview-card share-preview-more" data-testid="share-preview-more">
          <div className="share-preview-thumb">
            <span className="muted">{t("share.preview.more", { count: more })}</span>
          </div>
        </div>
      )}
    </div>
  );
}
