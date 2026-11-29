/**
 * Markups and issue pins on DWG/DXF drawings (#207 P2), with the same markup store, draft-to-publish
 * flow and issue dialog as the PDF viewer. Shapes are stored in drawing coordinates (model space,
 * page 1), so they stay on the drawing at every zoom; line widths and text keep their screen size.
 * The SVG layer only takes the pointer while a markup tool is on, so panning and zooming work as usual.
 * Stamps and the highlighter are the PDF viewer's (#241). Paper-space layouts have their own markups:
 * the model is page 1, layout n (0-based) is page n + 2, in the layout's sheet coordinates.
 */
import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import * as THREE from "three";
import type { DxfViewer } from "dxf-viewer";
import type { IssueLinkDto, MarkupDto, MarkupShape, MarkupStamp, PdfPoint } from "@sitekeep/shared";
import { api, formatDate } from "../../shared/api/api";
import { useAuth } from "../../app/context/auth";
import { SHAPE_LABEL_KEYS, ShapeSvg, shapeBox, stampColour, stampLabel, unionBox, type Projection, type Px } from "../../pdf/shapes";
import { MarkupIssueDialog } from "../../features/documents/components/MarkupIssueDialog";

export type CadMarkupTool = "pen" | "highlight" | "rect" | "cloud" | "arrow" | "text" | "stamp" | "pin";
export const CAD_MARKUP_TOOLS: { id: CadMarkupTool; icon: string }[] = [
  { id: "pen", icon: "✎" },
  { id: "highlight", icon: "🖍" },
  { id: "rect", icon: "▭" },
  { id: "cloud", icon: "☁" },
  { id: "arrow", icon: "↗" },
  { id: "text", icon: "T" },
  { id: "stamp", icon: "▣" },
  { id: "pin", icon: "📍" },
];
const COLOR = "#d92d20";
const HIGHLIGHT_COLOR = "#fdb022";
/** Highlighter stroke (screen pixels: the drawing's markups keep their screen size). */
const HIGHLIGHT_WIDTH = 12;
/** Markup page of the model (1) or of a paper-space layout (0-based index → 2, 3, …). */
export const cadMarkupPage = (layout: number) => (layout >= 0 ? layout + 2 : 1);

export function useCadMarkup(o: {
  projectId: string;
  versionId: string;
  fileName: string;
  version: number;
  viewer: DxfViewer | null;
  host: HTMLDivElement | null;
  loaded: boolean;
  /** Model (-1) or the index of the shown paper-space layout. */
  layout?: number;
  /** Name of the shown layout (issue text). */
  layoutName?: string | null;
}) {
  const { t } = useTranslation(["documents", "viewers", "common"]);
  const { user } = useAuth();
  const [tool, setTool] = useState<CadMarkupTool | null>(null);
  const [links, setLinks] = useState<IssueLinkDto[]>([]);
  const [canMarkup, setCanMarkup] = useState(false);
  const [drawing, setDrawing] = useState<MarkupShape | null>(null);
  const [textAt, setTextAt] = useState<PdfPoint | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [issueFor, setIssueFor] = useState<MarkupDto | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [stamp, setStamp] = useState<MarkupStamp>("approved");
  const page = cadMarkupPage(o.layout ?? -1);
  const [allMarkups, setAllMarkups] = useState<MarkupDto[]>([]);

  useEffect(() => {
    let alive = true;
    Promise.all([api.markups(o.projectId, o.versionId), api.versionIssueLinks(o.projectId, o.versionId), api.versionInfo(o.projectId, o.versionId)]).then(
      ([m, l, info]) => {
        if (!alive) return;
        setAllMarkups(m);
        setLinks(l);
        setCanMarkup(info.canMarkup);
      },
      // Markups are an extra: the drawing still opens without them.
      () => alive && setCanMarkup(false),
    );
    return () => {
      alive = false;
    };
  }, [o.projectId, o.versionId, tick]);

  // Screen ↔ drawing coordinates through the viewer's camera (as the measuring tools do).
  // Rebuilt on every render: the viewer re-renders this hook whenever the camera moves.
  const pr: Projection | null = (() => {
    const v = o.viewer;
    const h = o.host;
    if (!v || !h || !o.loaded) return null;
    return {
      scale: 1,
      toPx: (p: PdfPoint) => {
        const org = v.GetOrigin();
        const ndc = new THREE.Vector3(p[0] - org.x, p[1] - org.y, 0).project(v.GetCamera());
        return [((ndc.x + 1) / 2) * h.clientWidth, ((1 - ndc.y) / 2) * h.clientHeight] as Px;
      },
      toPdf: (px: Px): PdfPoint => {
        const org = v.GetOrigin();
        const s = new THREE.Vector3((px[0] * 2) / h.clientWidth - 1, (-px[1] * 2) / h.clientHeight + 1, 1).unproject(v.GetCamera());
        return [s.x + org.x, s.y + org.y];
      },
    };
  })();

  const markups = useMemo(() => allMarkups.filter((m) => m.page === page), [allMarkups, page]);
  const setMarkups = setAllMarkups;
  // Another sheet: nothing half drawn or selected carries over.
  useEffect(() => {
    setSelectedId(null);
    setDrawing(null);
    setTextAt(null);
  }, [page]);

  const linksByMarkup = useMemo(() => {
    const map = new Map<string, IssueLinkDto[]>();
    for (const l of links) if (l.kind === "markup") map.set(l.targetId, [...(map.get(l.targetId) ?? []), l]);
    return map;
  }, [links]);
  const myDrafts = markups.filter((m) => !m.published && m.authorId === user?.id);
  const selected = markups.find((m) => m.id === selectedId) ?? null;

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  async function save(shape: MarkupShape) {
    await act(async () => {
      const m = await api.createMarkup(o.projectId, o.versionId, { page, shapes: [shape] });
      setMarkups((list) => [...list, m]);
      setSelectedId(m.id);
      // A pin is for an issue: the dialog opens at once.
      if (shape.type === "pin") setIssueFor(m);
    });
  }

  const px = (e: ReactPointerEvent<SVGSVGElement>): Px => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (!pr || !tool || !canMarkup) return;
    e.preventDefault();
    const p = pr.toPdf(px(e));
    if (tool === "text") return setTextAt(p);
    if (tool === "pin") return void save({ type: "pin", color: COLOR, width: 2, at: p });
    if (tool === "stamp") {
      const note = `${user?.name ?? ""} · ${formatDate(new Date().toISOString())}`.trim();
      return void save({ type: "stamp", color: stampColour(stamp), width: 2, at: p, stamp, note, size: 16 });
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "pen") setDrawing({ type: "pen", color: COLOR, width: 2, points: [p] });
    else if (tool === "highlight") setDrawing({ type: "highlight", color: HIGHLIGHT_COLOR, width: HIGHLIGHT_WIDTH, points: [p] });
    else setDrawing({ type: tool, color: COLOR, width: 2, from: p, to: p });
  }
  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (!drawing || !pr) return;
    const p = pr.toPdf(px(e));
    if (drawing.type === "pen" || drawing.type === "highlight") setDrawing({ ...drawing, points: [...drawing.points, p] });
    else if ("to" in drawing) setDrawing({ ...drawing, to: p });
  }
  function onPointerUp() {
    if (!drawing || !pr) return;
    const shape = drawing;
    setDrawing(null);
    const b = shapeBox(shape, pr);
    if (Math.max(b.w, b.h) < 4 || ((shape.type === "pen" || shape.type === "highlight") && shape.points.length < 2)) return;
    void save(shape);
  }

  const overlay = pr ? (
    <>
      <svg
        className={`cad-markup-layer${tool ? " active" : ""}`}
        data-testid="cad-markup-layer"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {markups.map((m) => (
          <g
            key={m.id}
            opacity={m.published ? 1 : 0.75}
            style={{ cursor: "pointer", pointerEvents: "visiblePainted" }}
            onPointerDown={(e) => {
              if (tool) return;
              e.stopPropagation();
              setSelectedId(m.id);
            }}
          >
            {m.shapes.map((s, i) => (
              <ShapeSvg key={i} shape={s} pr={pr} hit={!tool} />
            ))}
          </g>
        ))}
        {selected && <SelectionRect markup={selected} pr={pr} />}
        {drawing && <ShapeSvg shape={drawing} pr={pr} />}
      </svg>
      {markups.map((m) => {
        const l = linksByMarkup.get(m.id);
        if (!l?.length) return null;
        const b = unionBox(m.shapes.map((s) => shapeBox(s, pr)));
        return (
          <div key={m.id} className="pdf-issue-badges" style={{ left: b.x + b.w, top: b.y - 10 }}>
            {l.map((x) => (
              <Link key={x.id} to={`/projects/${o.projectId}/issues/${x.issueId}`} className="badge info">
                #{x.issue?.number}
              </Link>
            ))}
          </div>
        );
      })}
      {textAt && (
        <textarea
          autoFocus
          className="pdf-text-editor"
          placeholder={t("documents:viewer.textPlaceholder")}
          style={{ left: pr.toPx(textAt)[0], top: pr.toPx(textAt)[1], color: COLOR, fontSize: 14 }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") setTextAt(null);
          }}
          onBlur={(e) => {
            const text = e.currentTarget.value.trim();
            const at = textAt;
            setTextAt(null);
            if (text) void save({ type: "text", color: COLOR, width: 2, at, text, size: 14 });
          }}
        />
      )}
    </>
  ) : null;

  /** The markup list: select, publish drafts, delete own, open an issue. */
  const panel = (
    <div className="cad-markups" data-testid="cad-markups">
      <div className="row">
        <strong>{t("documents:viewer.markups.heading")}</strong>
        <span className="spacer" />
        {canMarkup && myDrafts.length > 0 && (
          <button
            className="small"
            onClick={() =>
              void act(async () => {
                const done = new Map<string, MarkupDto>();
                for (const m of myDrafts) done.set(m.id, await api.publishMarkup(o.projectId, m.id));
                setMarkups((list) => list.map((m) => done.get(m.id) ?? m));
              })
            }
            data-testid="cad-publish-drafts"
          >
            {t("documents:viewer.actions.publishDrafts", { count: myDrafts.length })}
          </button>
        )}
      </div>
      {msg && <p className="error small">{msg}</p>}
      {!markups.length && <p className="muted small">{canMarkup ? t("documents:viewer.markups.emptyCanDraw") : t("documents:viewer.markups.empty")}</p>}
      {markups.map((m) => (
        <div key={m.id} className={`model-item small${m.id === selectedId ? " active" : ""}`} onClick={() => setSelectedId(m.id)}>
          <span style={{ flex: 1 }}>
            {m.shapes.map((s) => t(SHAPE_LABEL_KEYS[s.type])).join(", ")}
            {m.shapes[0]?.type === "text" && <span className="muted"> “{m.shapes[0].text.slice(0, 30)}”</span>}
            {m.shapes[0]?.type === "stamp" && <span className="muted"> {stampLabel(m.shapes[0].stamp)}</span>}
            <span className="muted"> · {m.authorName}</span>
          </span>
          <span className={`badge ${m.published ? "ok" : "warn"}`}>{m.published ? t("documents:viewer.status.published") : t("documents:viewer.status.draft")}</span>
        </div>
      ))}
      {selected && (
        <div className="row wrap" style={{ marginTop: 6 }}>
          {canMarkup && !linksByMarkup.get(selected.id)?.length && (
            <button className="small" onClick={() => setIssueFor(selected)}>
              {t("documents:viewer.actions.createIssue")}
            </button>
          )}
          {selected.authorId === user?.id && canMarkup && (
            <button
              className="small danger"
              onClick={() =>
                void act(async () => {
                  await api.deleteMarkup(o.projectId, selected.id);
                  setMarkups((list) => list.filter((m) => m.id !== selected.id));
                  setSelectedId(null);
                })
              }
            >
              {t("common:actions.delete")}
            </button>
          )}
        </div>
      )}
      {issueFor && (
        <MarkupIssueDialog
          markup={issueFor}
          fileName={o.fileName}
          version={o.version}
          versionId={o.versionId}
          page={page}
          initialDescription={o.layoutName ? `${o.fileName} · V${o.version} · ${o.layoutName}` : undefined}
          onClose={() => setIssueFor(null)}
          onCreated={(published) => {
            if (published) setMarkups((list) => list.map((m) => (m.id === published.id ? published : m)));
            setTick((x) => x + 1);
          }}
        />
      )}
    </div>
  );

  return { tool, setTool, canMarkup, overlay, panel, count: markups.length, stamp, setStamp };
}

function SelectionRect({ markup, pr }: { markup: MarkupDto; pr: Projection }) {
  const b = unionBox(markup.shapes.map((s) => shapeBox(s, pr)));
  return <rect x={b.x - 6} y={b.y - 6} width={b.w + 12} height={b.h + 12} fill="none" stroke="#2e90fa" strokeWidth={1.5} strokeDasharray="5 4" pointerEvents="none" />;
}
