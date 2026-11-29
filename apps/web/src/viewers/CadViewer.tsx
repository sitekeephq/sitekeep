/**
 * DWG/DXF viewer: dxf-viewer (MPL-2.0, three.js) in its own lazy chunk; parsing runs in a web
 * worker. DWG files arrive as DXF converted on the server (LibreDWG). When the server has built the
 * drawing's 2D scene, it is loaded instead of the DXF (cad/scene-loader.ts; cad/CadGate.tsx picks).
 * Pan/zoom, fit (robust:
 * stray far-away entities do not shrink the drawing to a dot; "Tümünü Göster" for the full
 * extents), layers, model space only or all, dark/light background. Measuring, snapping, units
 * and "Bilgi" live in ./cad/ (CadMeasure.tsx). Text uses bundled Noto Sans (latin + latin-ext:
 * Turkish letters), so nothing is fetched from the internet. `?layer=NAME` opens with only that
 * layer on (the version comparison links a layer's changes here). Every layer is listed with its
 * state: frozen and off layers are built but hidden when the drawing opens (as in AutoCAD) and
 * can be turned on; locked layers are marked (dxf.worker.ts, @sitekeep/shared cad-layers.ts).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { DxfViewer, type LayerInfo } from "dxf-viewer";
import { MARKUP_STAMPS, isLayoutLayer, layerHiddenByDefault, type CadLayerState, type MarkupStamp } from "@sitekeep/shared";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import notoLatin from "@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff?url";
import notoLatinExt from "@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff?url";
import { useLoad } from "../app/context/project";
import { webCapability } from "../sdk";
import { viewersApi } from "../shared/api/api-viewers";
import { formatPercent, dataLocale, intlLocale } from "../shared/lib/format";
import { MoreMenu } from "../shared/ui/MoreMenu";
import { usePhoneWidth } from "../shared/ui/RecordCards";
import { robustBounds, type RobustBounds } from "./cad/bounds";
import { cadMoreItems, type CadMoreKey } from "./cad/cad-phone";
import { useCadMeasure } from "./cad/CadMeasure";
import { CAD_MARKUP_TOOLS, useCadMarkup } from "./cad/CadMarkup";
import { SHAPE_LABEL_KEYS, stampLabel } from "../pdf/shapes";
import { TOOLS, toolLabel } from "./cad/measure";
import { scenePoints, type SceneObjectLike } from "./cad/scene-geometry";
import type { ViewerProps } from "./types";
import { sceneUrl, sceneWorkerFactory, type CadSource } from "./cad/scene-loader";
import { applyWipeoutOrder, layoutBounds, patchWipeouts, showLayout } from "./cad/layout-view";

/** Canvas background presets (the only fixed colours of the viewers). */
const BACKGROUNDS = { dark: "#1f2329", light: "#ffffff" } as const;
type Bg = keyof typeof BACKGROUNDS;

/** Loading phases of dxf-viewer. */
const PHASES = ["font", "fetch", "parse", "prepare"] as const;
const isPhase = (p: string): p is (typeof PHASES)[number] => (PHASES as readonly string[]).includes(p);

type PanelLayer = LayerInfo & Partial<CadLayerState> & { visible: boolean };

/**
 * Wraps a dxf-viewer worker factory to read the layer states from the scene the worker sends
 * (DxfViewer.GetLayers() reports only name, display name and colour).
 */
function withLayerStateCapture(factory: () => Worker, onStates: (states: Map<string, Partial<CadLayerState>>) => void): () => Worker {
  return () => {
    const w = factory();
    w.addEventListener("message", (e: MessageEvent<{ type?: string; data?: { scene?: { layers?: ({ name: string } & Partial<CadLayerState>)[] } } }>) => {
      const layers = e.data?.type === "LOAD" ? e.data.data?.scene?.layers : undefined;
      if (layers) onStates(new Map(layers.map((l) => [l.name, { frozen: !!l.frozen, off: !!l.off, locked: !!l.locked }])));
    });
    return w;
  };
}

function prefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export default function CadViewer({ projectId, info, source = "dxf", notice = null }: ViewerProps & { source?: CadSource; notice?: string | null }) {
  const { t } = useTranslation(["viewers", "documents"]);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<DxfViewer | null>(null);
  const [bg, setBg] = useState<Bg>(() => (prefersDark() ? "dark" : "light"));
  const [modelOnly, setModelOnly] = useState(false);
  /** Model (-1) or the index of a paper-space layout (drawings rewritten for the viewer, #216). */
  const [space, setSpace] = useState(-1);
  const [layers, setLayers] = useState<PanelLayer[]>([]);
  const [progress, setProgress] = useState<string | null>(() => t("cad.messages.loading"));
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [, setViewTick] = useState(0);
  const [layerFilter, setLayerFilter] = useState("");
  const [showLayers, setShowLayers] = useState(() => window.innerWidth > 760);
  const phone = usePhoneWidth();
  const robust = useRef<{ v: DxfViewer; hidden: string; b: RobustBounds | null } | null>(null);

  const preview = info.previews.find((p) => p.kind === "dxf");
  // The prebuilt scene, or the DXF (the original, or the one converted from a DWG).
  const url = source === "scene" ? sceneUrl(projectId, info, modelOnly) : viewersApi.previewUrl(projectId, info.versionId, "dxf");
  const encoding = preview?.meta.encoding ?? "utf-8";
  const normalized = preview?.meta.cad?.normalize;
  const sheets = normalized?.layouts ?? [];
  const sheet = space >= 0 ? (sheets[space] ?? null) : null;

  // Create the viewer and load the drawing (again when "model space only" changes).
  useEffect(() => {
    const el = host.current!;
    let disposed = false;
    setError(null);
    setWarning(null);
    setLayers([]);
    setProgress(t("cad.messages.loading"));
    let v: DxfViewer;
    try {
      v = new DxfViewer(el, {
        autoResize: true,
        clearColor: new THREE.Color(BACKGROUNDS[bg]),
        colorCorrection: true,
        antialias: true,
        fileEncoding: encoding,
        sceneOptions: { suppressPaperSpace: modelOnly },
      });
    } catch (e) {
      setError(t("cad.errors.webgl", { message: (e as Error).message }));
      setProgress(null);
      return;
    }
    viewer.current = v;
    const onView = () => setViewTick((n) => n + 1);
    const onMessage = (e: Event) => {
      const d = (e as CustomEvent<{ message: string; level: string }>).detail;
      if (d.level !== "info" && /missing fonts/i.test(d.message)) setWarning(t("cad.messages.missingGlyphs"));
    };
    v.Subscribe("viewChanged", onView);
    patchWipeouts(v);
    v.Subscribe("message", onMessage);
    let states = new Map<string, Partial<CadLayerState>>();
    const factory = source === "scene" ? sceneWorkerFactory() : () => new Worker(new URL("./dxf.worker.ts", import.meta.url), { type: "module" });
    v.Load({
      url,
      fonts: [notoLatin, notoLatinExt],
      workerFactory: withLayerStateCapture(factory, (s) => (states = s)),
      progressCbk: (phase, done, total) => {
        if (disposed) return;
        const name = isPhase(phase) ? t(`cad.phases.${phase}`) : phase;
        setProgress(total ? t("cad.progressPercent", { phase: name, percent: formatPercent(done / total) }) : t("cad.progress", { phase: name }));
      },
    }).then(
      () => {
        if (disposed) return;
        setProgress(null);
        // `?layer=NAME` (version comparison): only that layer is shown at first. Otherwise frozen
        // and off layers start hidden, as in AutoCAD.
        const only = new URLSearchParams(window.location.search).get("layer");
        const all = [...v.GetLayers(true)].map((l) => ({ ...l, ...states.get(l.name) }));
        const isolate = only !== null && all.some((l) => l.name === only);
        const shown = (l: (typeof all)[number]) => (isolate ? l.name === only : !layerHiddenByDefault(l));
        let hidden = 0;
        for (const l of all)
          if (!shown(l) || isLayoutLayer(l.name)) {
            v.ShowLayer(l.name, false);
            hidden++;
          }
        if (normalized?.wipeoutBelow) applyWipeoutOrder(v, normalized.wipeoutBelow);
        if (hidden || normalized) v.Render();
        // Layout inserts are not drawing layers: the layout picker shows them.
        setLayers(all.filter((l) => !isLayoutLayer(l.name)).map((l) => ({ ...l, visible: shown(l) })).sort((a, b) => a.displayName.localeCompare(b.displayName, dataLocale())));
      },
      (e: unknown) => {
        if (disposed) return;
        setProgress(null);
        const msg = e instanceof Error ? e.message : typeof e === "string" ? e : String((e as { message?: unknown })?.message ?? e);
        setError(t("cad.errors.openFailed", { message: msg }));
      },
    );
    return () => {
      disposed = true;
      viewer.current = null;
      v.Destroy();
    };
    // Background changes are applied without reloading (below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, encoding, modelOnly]);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.SetClearColor(BACKGROUNDS[bg]);
    v.Render();
    // Layer colours are corrected against the background.
    setLayers((ls) => {
      const now = new Map([...v.GetLayers(true)].map((l) => [l.name, l.color]));
      return ls.map((l) => ({ ...l, color: now.get(l.name) ?? l.color }));
    });
  }, [bg]);

  // Font warnings fade out so they do not cover the drawing.
  useEffect(() => {
    if (!warning) return;
    const timer = setTimeout(() => setWarning(null), 8000);
    return () => clearTimeout(timer);
  }, [warning]);

  const loaded = progress === null && !error && !!viewer.current;

  // A layout takes over the drawing of the scene; back to the model when it changes or closes.
  const loadedNow = loaded ? viewer.current : null;
  useEffect(() => {
    if (!loadedNow || !sheet) return;
    return showLayout(loadedNow, sheet);
  }, [loadedNow, sheet]);
  // Measuring works in model coordinates only.
  const measurable = loaded && !sheet;

  const hiddenLayers = useMemo(
    () =>
      layers
        .filter((l) => !l.visible)
        .map((l) => l.name)
        .join("\n"),
    [layers],
  );
  /** Extents of the main body of the shown layers (scene coordinates), once per scene and set of hidden layers. */
  const mainBounds = (v: DxfViewer): RobustBounds | null => {
    if (robust.current?.v !== v || robust.current.hidden !== hiddenLayers) {
      const shown = (v.GetScene().children as unknown as SceneObjectLike[]).filter((o) => o.visible !== false);
      robust.current = { v, hidden: hiddenLayers, b: robustBounds(scenePoints(shown)) };
    }
    return robust.current.b;
  };
  /** Tümünü Göster: the full extents, stray entities included. */
  const fitAll = () => {
    const v = viewer.current;
    const lb = v && sheet ? layoutBounds(sheet, v.GetOrigin()) : null;
    if (v && lb) return v.FitView(lb.minX, lb.maxX, lb.minY, lb.maxY);
    const b = v?.GetBounds();
    if (!v || !b) return;
    const o = v.GetOrigin();
    v.FitView(b.minX - o.x, b.maxX - o.x, b.minY - o.y, b.maxY - o.y);
  };
  /** Sığdır: the main body; far-away stray entities (e.g. one at 0,0 in a UTM drawing) are left out. */
  const fit = () => {
    const v = viewer.current;
    if (sheet) return fitAll();
    const b = v && mainBounds(v);
    if (!v || !b) return fitAll();
    v.FitView(b.minX, b.maxX, b.minY, b.maxY);
  };
  // The first view after loading is the smart fit too (the viewer itself fits the full extents,
  // frozen and off layers included).
  const loadedViewer = loaded ? viewer.current : null;
  useEffect(() => {
    if (!loadedViewer) return;
    const b = mainBounds(loadedViewer);
    if (b && (b.outliers > 0 || hiddenLayers)) loadedViewer.FitView(b.minX, b.maxX, b.minY, b.maxY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedViewer]);

  // Units: the server's drawing check already read $INSUNITS / $MEASUREMENT (meta.cad); older
  // previews without it stream the DXF header (never the scene URL).
  const cad = preview?.meta.cad;
  const units = useMemo(() => (cad ? { insunits: cad.insunits, measurement: cad.measurement ?? null } : null), [cad?.insunits, cad?.measurement]);
  // 2D takeoff comes from the Cost module; without it the measure tools only measure.
  const takeoffApi = webCapability("cost.takeoff");
  const takeoffState = useLoad(() => (takeoffApi ? takeoffApi.get(projectId, info.versionId).catch(() => null) : Promise.resolve(null)), [projectId, info.versionId]).data;
  const takeoff = useMemo(
    () =>
      takeoffApi && takeoffState?.canEdit
        ? {
            href: `/projects/${projectId}/takeoff/${info.versionId}`,
            save: async (kind: "length" | "area", points: [number, number][], metresPerUnit: number) => {
              await takeoffApi.add(projectId, info.versionId, { page: 1, kind, points, drawingUnits: metresPerUnit });
            },
          }
        : null,
    [takeoffState?.canEdit, projectId, info.versionId],
  );
  const m = useCadMeasure({ viewer: viewer.current, host: host.current, loaded: measurable, bg, hiddenLayers, dxfUrl: viewersApi.previewUrl(projectId, info.versionId, "dxf"), units, fileName: info.fileName, takeoff });

  // Markups and issue pins (the shared markup store, like the PDF viewer): the model and each layout have their own.
  const mk = useCadMarkup({
    projectId,
    versionId: info.versionId,
    fileName: info.fileName,
    version: info.version,
    viewer: viewer.current,
    host: host.current,
    loaded,
    layout: sheet ? space : -1,
    layoutName: sheet?.name ?? null,
  });
  const [showMarkups, setShowMarkups] = useState(false);
  // One tool at a time: a markup tool ends measuring and the other way round.
  useEffect(() => {
    if (m.tool) mk.setTool(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.tool]);
  const pickMarkupTool = (id: (typeof CAD_MARKUP_TOOLS)[number]["id"]) => {
    m.setTool(null);
    mk.setTool(mk.tool === id ? null : id);
    setShowMarkups(true);
  };

  const setLayer = (name: string, visible: boolean) => {
    viewer.current?.ShowLayer(name, visible);
    viewer.current?.Render();
    setLayers((ls) => ls.map((l) => (l.name === name ? { ...l, visible } : l)));
  };
  const visibleLayers = layers.filter((l) => !layerFilter || l.displayName.toLocaleLowerCase(dataLocale()).includes(layerFilter.toLocaleLowerCase(dataLocale())));
  const setMany = (list: PanelLayer[], visible: boolean) => {
    const names = new Set(list.map((l) => l.name));
    for (const name of names) viewer.current?.ShowLayer(name, visible);
    viewer.current?.Render();
    setLayers((ls) => ls.map((l) => (names.has(l.name) ? { ...l, visible } : l)));
  };
  /** Tümünü Aç / Tümünü Kapat: the layers in the list (the search result when searching). */
  const setAll = (visible: boolean) => setMany(visibleLayers, visible);
  /** Frozen and off layers (hidden when the drawing opens): shown or hidden together. */
  const stateHidden = layers.filter(layerHiddenByDefault);
  const stateHiddenOn = stateHidden.length > 0 && stateHidden.every((l) => l.visible);

  const toggleBg = () => setBg((b) => (b === "dark" ? "light" : "dark"));
  const onMore = (k: CadMoreKey) => {
    if (k === "fit_all") fitAll();
    else if (k === "snap") m.setSnapOn(!m.snapOn);
    else if (k === "bg") toggleBg();
    else if (k === "model") setModelOnly((x) => !x);
    else if (k === "copy") void m.copy();
    else if (k === "clear") m.clear();
    else m.setTool(m.tool === k ? null : k);
  };

  return (
    <>
      <div className="vw-tool">
        <button className="small" onClick={fit} title={t("cad.toolbar.fitHint")}>
          ⤢ {t("actions.fit")}
        </button>
        {!phone && (
          <>
            <button className="small" onClick={fitAll} title={t("cad.toolbar.fitAllHint")}>
              {t("cad.toolbar.actions.fitAll")}
            </button>
            <span className="cad-tool-sep" aria-hidden="true" />
            {TOOLS.map((tool) => (
              <button
                key={tool.key}
                className={`small${m.tool === tool.key ? " on" : ""}`}
                aria-pressed={m.tool === tool.key}
                disabled={!measurable}
                onClick={() => m.setTool(m.tool === tool.key ? null : tool.key)}
              >
                {tool.icon} {toolLabel(tool.key)}
              </button>
            ))}
            <button
              className={`small${m.snapOn ? " on" : ""}`}
              aria-pressed={m.snapOn}
              onClick={() => m.setSnapOn(!m.snapOn)}
              title={t("cad.toolbar.snapHint")}
            >
              ⌁ {t("cad.toolbar.actions.snap")}
            </button>
            <span className="cad-tool-sep" aria-hidden="true" />
            <button className="small" onClick={toggleBg} title={t("cad.toolbar.backgroundHint")}>
              {bg === "dark" ? `☀ ${t("cad.toolbar.actions.lightBackground")}` : `☾ ${t("cad.toolbar.actions.darkBackground")}`}
            </button>
            {!normalized && (
              <button className={`small${modelOnly ? " on" : ""}`} onClick={() => setModelOnly((x) => !x)} title={t("cad.toolbar.modelOnlyHint")}>
                {t("cad.toolbar.actions.modelSpaceOnly")}
              </button>
            )}
          </>
        )}
        {sheets.length > 0 && (
          <select
            className="small cad-space"
            aria-label={t("cad.toolbar.space")}
            title={t("cad.toolbar.spaceHint")}
            value={space}
            disabled={!loaded}
            onChange={(e) => {
              m.setTool(null);
              setSpace(Number(e.target.value));
            }}
          >
            <option value={-1}>{t("cad.toolbar.model")}</option>
            {sheets.map((l, i) => (
              <option key={l.layer} value={i}>
                {l.name}
              </option>
            ))}
          </select>
        )}
        {mk.canMarkup && (
          <>
            <span className="cad-tool-sep" aria-hidden="true" />
            {CAD_MARKUP_TOOLS.map((tool) => (
              <button
                key={tool.id}
                className={`small${mk.tool === tool.id ? " on" : ""}`}
                aria-pressed={mk.tool === tool.id}
                disabled={!loaded}
                title={t(SHAPE_LABEL_KEYS[tool.id])}
                aria-label={t(SHAPE_LABEL_KEYS[tool.id])}
                onClick={() => pickMarkupTool(tool.id)}
                data-testid={`cad-markup-${tool.id}`}
              >
                <span aria-hidden="true">{tool.icon}</span>
                {!phone && <> {t(SHAPE_LABEL_KEYS[tool.id])}</>}
              </button>
            ))}
            {mk.tool === "stamp" && (
              <select
                value={mk.stamp}
                onChange={(e) => mk.setStamp(e.target.value as MarkupStamp)}
                style={{ width: "auto", padding: "2px 6px" }}
                aria-label={t("documents:viewer.stampKind")}
                data-testid="cad-stamp-kind"
              >
                {MARKUP_STAMPS.map((k) => (
                  <option key={k} value={k}>
                    {stampLabel(k)}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        <button className={`small${showMarkups ? " on" : ""}`} onClick={() => setShowMarkups((x) => !x)} data-testid="cad-markups-toggle">
          {t("cad.toolbar.actions.markups", { count: mk.count })}
        </button>
        <button className={`small${showLayers ? " on" : ""}`} onClick={() => setShowLayers((x) => !x)}>
          {t("cad.toolbar.actions.layers", { count: layers.length })}
        </button>
        {phone && <MoreMenu items={cadMoreItems({ loaded: measurable, tool: m.tool, snap: m.snapOn, bg, modelOnly, normalized: !!normalized, count: m.items.length })} onSelect={onMore} />}
      </div>
      <div className="cad" style={showLayers || showMarkups ? undefined : { gridTemplateColumns: "1fr", gridTemplateRows: "1fr" }}>
        <div className={`cad-canvas${m.tool ? " measuring" : ""}`}>
          {/* dxf-viewer makes its container position: relative, so it is sized, not inset. */}
          <div ref={host} style={{ width: "100%", height: "100%" }} />
          {m.overlay}
          {mk.overlay}
          {m.hint}
          {m.panel}
          {(progress || error || warning || notice) && (
            <div className={`cad-status${error ? " error" : ""}`}>
              {progress && <span className="vw-spin" />}
              {error ?? progress ?? warning ?? notice}
            </div>
          )}
        </div>
        {(showLayers || showMarkups) && (
          <div className="cad-layers">
            {showMarkups && mk.panel}
            {showLayers && (
            <>
            <input type="search" placeholder={t("cad.layers.placeholder")} value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)} style={{ marginBottom: 6 }} />
            <div className="row" style={{ marginBottom: 6 }}>
              <button className="small" onClick={() => setAll(true)}>
                {t("cad.layers.actions.allOn")}
              </button>
              <button className="small" onClick={() => setAll(false)}>
                {t("cad.layers.actions.allOff")}
              </button>
            </div>
            {stateHidden.length > 0 && (
              <button
                className={`small cad-layers-frozen${stateHiddenOn ? " on" : ""}`}
                aria-pressed={stateHiddenOn}
                onClick={() => setMany(stateHidden, !stateHiddenOn)}
                title={t("cad.layers.frozenHint")}
              >
                {t("cad.layers.actions.showFrozen", { count: stateHidden.length })}
              </button>
            )}
            {visibleLayers.map((l) => (
              <label key={l.name} className={`cad-layer${layerHiddenByDefault(l) ? " cad-layer-hidden" : ""}`}>
                <input type="checkbox" checked={l.visible} onChange={(e) => setLayer(l.name, e.target.checked)} />
                <span className="cad-swatch" style={{ background: `#${l.color.toString(16).padStart(6, "0")}` }} />
                <span className="cad-layer-name">{l.displayName}</span>
                {l.frozen && <span className="cad-layer-state">{t("cad.layers.state.frozen")}</span>}
                {l.off && <span className="cad-layer-state">{t("cad.layers.state.off")}</span>}
                {l.locked && <span className="cad-layer-state">{t("cad.layers.state.locked")}</span>}
              </label>
            ))}
            {!layers.length && !progress && <p className="muted small">{t("cad.layers.empty")}</p>}
            {layers.length > 0 && !visibleLayers.length && <p className="muted small">{t("cad.layers.noMatch")}</p>}
            </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
