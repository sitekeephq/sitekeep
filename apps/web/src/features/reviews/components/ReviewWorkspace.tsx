/**
 * Review page (#207): the review's files side by side, with markups and stamps that belong to the
 * review. They are seen by the review's people here only and reach the file's own markups when
 * released ("Dosyaya Aktar"; server: workflow/routes/review-page.ts). Files can be removed here while
 * the review runs (adding is in the detail header). Imported reviews (ACC, `external`) are read-only.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { PageViewport } from "pdfjs-dist";
import type { MarkupDto, MarkupShape, MarkupStamp, ReviewDetailDto } from "@sitekeep/shared";
import { useAuth } from "../../../app/context/auth";
import { useProject } from "../../../app/context/project";
import { PdfPages } from "../../documents/components/PdfPages";
import { SHAPE_LABEL_KEYS, ShapeSvg, stampColour, stampLabel, type Projection, type Px } from "../../../pdf/shapes";
import { useAsk } from "../../../shared/ui/Ask";
import { reviewPageApi } from "../api";

// DWG / DXF: the drawing viewer of /open/:vid in the pane (its own chunk).
const ReviewCadPane = lazy(() => import("./ReviewCadPane"));

type ReviewFile = ReviewDetailDto["files"][number];
type Tool = "none" | "stamp" | "cloud" | "text";

/** The review's stamps: the PDF viewer's stamp kinds (#241), one model and one renderer. */
const STAMPS: readonly MarkupStamp[] = ["approved", "approved_with_comments", "revise", "rejected"];
const TOOL_KEYS = { none: "workspace.tools.none", stamp: "workspace.tools.stamp", cloud: "workspace.tools.cloud", text: "workspace.tools.text" } as const;

function kindOf(name: string): "pdf" | "image" | "cad" | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "dwg" || ext === "dxf") return "cad";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  return null;
}

function projection(vp: PageViewport, scale: number): Projection {
  return {
    toPx: (p) => vp.convertToViewportPoint(p[0], p[1]) as Px,
    toPdf: (p) => {
      const [x, y] = vp.convertToPdfPoint(p[0], p[1]) as [number, number];
      return [x, y];
    },
    scale,
  };
}

export function ReviewWorkspace({ review: r, onChanged }: { review: ReviewDetailDto; onChanged(d: ReviewDetailDto): void }) {
  const { t } = useTranslation(["reviews", "common"]);
  const project = useProject();
  const ask = useAsk();
  const viewable = r.files.filter((f) => kindOf(f.fileName));
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<string>(viewable[0]?.id ?? "");
  const [right, setRight] = useState<string>(viewable[1]?.id ?? "");
  const [sync, setSync] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const panes = useRef<(HTMLDivElement | null)[]>([null, null]);
  const syncing = useRef(false);

  // Files of the review changed (added / removed): keep the choice when the file is still there.
  useEffect(() => {
    if (left && !r.files.some((f) => f.id === left)) setLeft(viewable[0]?.id ?? "");
    if (right && !r.files.some((f) => f.id === right)) setRight("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.files]);

  const onScroll = useCallback(
    (from: number) => {
      if (!sync || syncing.current) return;
      const a = panes.current[from];
      const b = panes.current[1 - from];
      if (!a || !b) return;
      const ratio = a.scrollTop / Math.max(1, a.scrollHeight - a.clientHeight);
      syncing.current = true;
      b.scrollTop = ratio * Math.max(0, b.scrollHeight - b.clientHeight);
      requestAnimationFrame(() => (syncing.current = false));
    },
    [sync],
  );

  async function remove(f: ReviewFile) {
    const reason = await ask.prompt({
      title: t("workspace.files.removeTitle"),
      message: t("workspace.files.removeMessage", { name: f.fileName }),
      confirmLabel: t("workspace.files.remove"),
    });
    if (reason === null) return;
    setMsg(null);
    try {
      onChanged(await reviewPageApi.removeFile(project.id, r.id, f.id, reason));
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="card review-workspace" data-testid="review-workspace">
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <h3 style={{ margin: 0 }}>{t("workspace.title")}</h3>
        <span className="muted small">{t("workspace.hint")}</span>
        <div className="spacer" />
        <button type="button" className={open ? "" : "primary"} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? t("workspace.close") : t("workspace.open")}
        </button>
      </div>
      {r.canEditFiles && r.files.length > 1 && (
        <ul className="review-ws-files">
          {r.files.map((f) => (
            <li key={f.id} className="row" style={{ gap: 8 }}>
              <span>
                {f.fileName} <span className="badge">V{f.version}</span>
              </span>
              <div className="spacer" />
              <button type="button" className="small ghost" onClick={() => void remove(f)}>
                {t("workspace.files.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <p className="error" role="alert">
          {msg}
        </p>
      )}
      {open && (
        <>
          <div className="row wrap" style={{ gap: 12, margin: "10px 0" }}>
            <label className="row" style={{ gap: 6 }}>
              {t("workspace.left")}
              <select value={left} onChange={(e) => setLeft(e.target.value)} aria-label={t("workspace.left")}>
                <option value="">{t("workspace.none")}</option>
                {r.files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fileName} (V{f.version})
                  </option>
                ))}
              </select>
            </label>
            <label className="row" style={{ gap: 6 }}>
              {t("workspace.right")}
              <select value={right} onChange={(e) => setRight(e.target.value)} aria-label={t("workspace.right")}>
                <option value="">{t("workspace.none")}</option>
                {r.files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fileName} (V{f.version})
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} /> {t("workspace.syncScroll")}
            </label>
          </div>
          <div className="review-ws-panes">
            {[left, right].map((id, i) => {
              const f = r.files.find((x) => x.id === id);
              return (
                <div key={i} className="review-ws-pane" data-testid={`review-pane-${i}`}>
                  {f ? (
                    <ReviewPane review={r} file={f} scrollRef={(el) => (panes.current[i] = el)} onScroll={() => onScroll(i)} />
                  ) : (
                    <p className="muted">{t("workspace.none")}</p>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function ReviewPane({
  review: r,
  file: f,
  scrollRef,
  onScroll,
}: {
  review: ReviewDetailDto;
  file: ReviewFile;
  scrollRef(el: HTMLDivElement | null): void;
  onScroll(): void;
}) {
  const { t } = useTranslation(["reviews", "common", "documents"]);
  const project = useProject();
  const { user } = useAuth();
  const ask = useAsk();
  const kind = kindOf(f.fileName);
  const url = reviewPageApi.contentUrl(project.id, r.id, f.id);
  const [markups, setMarkups] = useState<MarkupDto[]>([]);
  const [tool, setTool] = useState<Tool>("none");
  const [stamp, setStamp] = useState<MarkupStamp>("approved");
  const [drag, setDrag] = useState<{ page: number; from: Px; to: Px } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const canDraw = !!r.canMarkup && kind === "pdf";
  const mayRelease = (m: MarkupDto) => !m.releasedAt && (m.authorId === user?.id || r.startedBy === user?.id || !!project.isProjectAdmin);

  useEffect(() => {
    let alive = true;
    reviewPageApi.markups(project.id, r.id, f.fileVersionId).then(
      (list) => alive && setMarkups(list),
      (e: Error) => alive && setMsg(e.message),
    );
    return () => {
      alive = false;
    };
  }, [project.id, r.id, f.fileVersionId]);

  async function save(page: number, shape: MarkupShape) {
    setMsg(null);
    try {
      const m = await reviewPageApi.createMarkup(project.id, r.id, { versionId: f.fileVersionId, page, shapes: [shape] });
      setMarkups((list) => [...list, m]);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  function point(e: ReactPointerEvent<HTMLDivElement>): Px {
    const box = e.currentTarget.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  async function down(e: ReactPointerEvent<HTMLDivElement>, page: number, pr: Projection) {
    if (!canDraw || tool === "none") return;
    const p = point(e);
    if (tool === "cloud") {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ page, from: p, to: p });
      return;
    }
    if (tool === "stamp") {
      await save(page, { type: "stamp", at: pr.toPdf(p), stamp, note: "", size: 16, color: stampColour(stamp), width: 2 });
      return;
    }
    const text = await ask.prompt({ title: t("workspace.tools.text"), message: t("workspace.notePrompt") });
    if (text?.trim()) await save(page, { type: "text", at: pr.toPdf(p), text: text.trim(), size: 12, color: "#b42318", width: 1 });
  }

  async function up(page: number, pr: Projection) {
    if (!drag || drag.page !== page) return;
    const d = drag;
    setDrag(null);
    if (Math.abs(d.to[0] - d.from[0]) < 6 || Math.abs(d.to[1] - d.from[1]) < 6) return;
    await save(page, { type: "cloud", from: pr.toPdf(d.from), to: pr.toPdf(d.to), color: "#d92d20", width: 2 });
  }

  async function release(m: MarkupDto) {
    const ok = await ask.confirm({ title: t("workspace.markups.releaseTitle"), message: t("workspace.markups.releaseMessage"), confirmLabel: t("workspace.markups.release") });
    if (!ok) return;
    try {
      const done = await reviewPageApi.releaseMarkup(project.id, r.id, m.id);
      setMarkups((list) => list.map((x) => (x.id === m.id ? done : x)));
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  async function remove(m: MarkupDto) {
    try {
      await reviewPageApi.deleteMarkup(project.id, r.id, m.id);
      setMarkups((list) => list.filter((x) => x.id !== m.id));
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="review-ws-pane-inner">
      <div className="row wrap review-ws-head" style={{ gap: 6 }}>
        <strong className="review-ws-name">
          {f.fileName} <span className="badge">V{f.version}</span>
        </strong>
        <div className="spacer" />
        {canDraw && (
          <>
            {(Object.keys(TOOL_KEYS) as Tool[]).map((k) => (
              <button key={k} type="button" className={`small${tool === k ? " primary" : ""}`} aria-pressed={tool === k} onClick={() => setTool(k)}>
                {t(TOOL_KEYS[k])}
              </button>
            ))}
            {tool === "stamp" && (
              <select value={stamp} onChange={(e) => setStamp(e.target.value as MarkupStamp)} aria-label={t("workspace.stampKind")}>
                {STAMPS.map((s) => (
                  <option key={s} value={s}>
                    {stampLabel(s)}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
      {msg && (
        <p className="small error" role="alert">
          {msg}
        </p>
      )}
      <div className="review-ws-scroll" ref={scrollRef} onScroll={onScroll}>
        {kind === "pdf" ? (
          <PdfPages
            url={url}
            maxWidth={1200}
            overlay={(page, scale, _size, vp) => {
              const pr = projection(vp, scale);
              const shapes = markups.filter((m) => m.page === page).flatMap((m) => m.shapes);
              return (
                <div
                  className={`review-ws-overlay${canDraw && tool !== "none" ? " drawing" : ""}`}
                  data-testid={`review-overlay-${page}`}
                  onPointerDown={(e) => void down(e, page, pr)}
                  onPointerMove={(e) => drag && drag.page === page && setDrag({ ...drag, to: point(e) })}
                  onPointerUp={() => void up(page, pr)}
                >
                  <svg width="100%" height="100%">
                    {shapes.map((s, i) => (
                      <ShapeSvg key={i} shape={s} pr={pr} />
                    ))}
                    {drag && drag.page === page && (
                      <rect
                        x={Math.min(drag.from[0], drag.to[0])}
                        y={Math.min(drag.from[1], drag.to[1])}
                        width={Math.abs(drag.to[0] - drag.from[0])}
                        height={Math.abs(drag.to[1] - drag.from[1])}
                        fill="none"
                        stroke="#d92d20"
                        strokeDasharray="4 3"
                      />
                    )}
                  </svg>
                </div>
              );
            }}
          />
        ) : kind === "cad" ? (
          <Suspense fallback={<p className="muted small">{t("common:status.loading")}</p>}>
            <ReviewCadPane projectId={project.id} versionId={f.fileVersionId} />
          </Suspense>
        ) : kind === "image" ? (
          <img src={url} alt={f.fileName} style={{ maxWidth: "100%" }} />
        ) : (
          <p className="muted">{t("workspace.noPreview")}</p>
        )}
      </div>
      <div className="review-ws-markups">
        <div className="small" style={{ fontWeight: 600 }}>
          {t("workspace.markups.title")}
        </div>
        {markups.length === 0 ? (
          <p className="muted small">{t("workspace.markups.empty")}</p>
        ) : (
          <ul data-testid="review-markups">
            {markups.map((m) => (
              <li key={m.id} className="row small" style={{ gap: 6 }}>
                <span>
                  {t("workspace.markups.page", { page: m.page })} · {m.authorName ?? "?"} ·{" "}
                  {m.shapes.map((s) => (s.type === "stamp" ? stampLabel(s.stamp) : s.type === "text" ? s.text : t(SHAPE_LABEL_KEYS[s.type]))).join(", ")}
                </span>
                <div className="spacer" />
                {m.releasedAt ? (
                  <span className="badge ok">{t("workspace.markups.released")}</span>
                ) : (
                  <>
                    {!r.external && mayRelease(m) && (
                      <button type="button" className="small" onClick={() => void release(m)}>
                        {t("workspace.markups.release")}
                      </button>
                    )}
                    {r.canMarkup && m.authorId === user?.id && (
                      <button type="button" className="small ghost" onClick={() => void remove(m)}>
                        {t("workspace.markups.delete")}
                      </button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
