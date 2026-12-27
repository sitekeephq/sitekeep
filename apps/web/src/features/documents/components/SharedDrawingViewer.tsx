/**
 * A shared drawing (DWG, DXF) in 2D on the page behind an external link (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * the in-app CAD viewer's engine (dxf-viewer) fed with the drawing's prebuilt 2D scene from the view session's
 * address (cad/scene-loader.ts), read-only: pan, zoom, Fit, model space only, background. Frozen and off layers
 * start hidden, as in AutoCAD and the in-app viewer. Never the DWG or a DXF: the scene only. Its own lazy chunk.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DxfViewer } from "dxf-viewer";
import * as THREE from "three";
import { isLayoutLayer, layerHiddenByDefault, type CadLayerState } from "@sitekeep/shared";
import { sceneWorkerFactory } from "../../../viewers/cad/scene-loader";
import { robustBounds } from "../../../viewers/cad/bounds";
import { scenePoints, type SceneObjectLike } from "../../../viewers/cad/scene-geometry";
import { applyWipeoutOrder, patchWipeouts } from "../../../viewers/cad/layout-view";
import "./shared-viewers.css";

const BACKGROUNDS = { dark: "#1f2329", light: "#ffffff" } as const;
type Bg = keyof typeof BACKGROUNDS;

/** The stand-in scene worker, with the layer states (frozen, off) read from the scene it hands over. */
function capturingFactory(onStates: (states: Map<string, Partial<CadLayerState>>) => void): () => Worker {
  const base = sceneWorkerFactory();
  return () => {
    const w = base();
    w.addEventListener("message", (e: MessageEvent<{ type?: string; data?: { scene?: { layers?: ({ name: string } & Partial<CadLayerState>)[] } } }>) => {
      const layers = e.data?.type === "LOAD" ? e.data.data?.scene?.layers : undefined;
      if (layers) onStates(new Map(layers.map((l) => [l.name, { frozen: !!l.frozen, off: !!l.off }])));
    });
    return w;
  };
}

export default function SharedDrawingViewer({
  url,
  modelSpaceUrl,
  wipeoutBelow,
  onError,
}: {
  url: string;
  modelSpaceUrl?: string;
  wipeoutBelow?: string[];
  onError(message: string): void;
}) {
  const { t } = useTranslation(["documents"]);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<DxfViewer | null>(null);
  const [modelOnly, setModelOnly] = useState(false);
  const [bg, setBg] = useState<Bg>(() => (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const [loading, setLoading] = useState(true);
  const source = modelOnly && modelSpaceUrl ? modelSpaceUrl : url;

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    let v: DxfViewer;
    try {
      v = new DxfViewer(host.current!, { autoResize: true, clearColor: new THREE.Color(BACKGROUNDS[bg]), colorCorrection: true, antialias: true });
    } catch (e) {
      onError((e as Error).message);
      return;
    }
    viewer.current = v;
    patchWipeouts(v);
    let states = new Map<string, Partial<CadLayerState>>();
    v.Load({ url: source, fonts: null, workerFactory: capturingFactory((s) => (states = s)) }).then(
      () => {
        if (disposed) return;
        for (const l of v.GetLayers(true)) if (isLayoutLayer(l.name) || layerHiddenByDefault(states.get(l.name))) v.ShowLayer(l.name, false);
        if (wipeoutBelow?.length) applyWipeoutOrder(v, wipeoutBelow);
        fit();
        setLoading(false);
      },
      (e: unknown) => {
        if (!disposed) onError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      disposed = true;
      viewer.current = null;
      v.Destroy();
    };
    // Background changes are applied without reloading (below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    v.SetClearColor(BACKGROUNDS[bg]);
    v.Render();
  }, [bg]);

  /** The main body of the shown layers (stray far-away entities left out), else the full extents. */
  function fit() {
    const v = viewer.current;
    if (!v) return;
    const shown = (v.GetScene().children as unknown as SceneObjectLike[]).filter((o) => o.visible !== false);
    const b = robustBounds(scenePoints(shown));
    if (b) return v.FitView(b.minX, b.maxX, b.minY, b.maxY, 0.05);
    const all = v.GetBounds();
    const o = v.GetOrigin();
    if (all) v.FitView(all.minX - o.x, all.maxX - o.x, all.minY - o.y, all.maxY - o.y, 0.05);
  }

  return (
    <div className="share-2d" data-testid="share-viewer-drawing" data-loaded={loading ? "false" : "true"}>
      <div className="share-2d-canvas">
        {/* dxf-viewer makes its container position: relative, so it is sized, not inset. */}
        <div ref={host} style={{ width: "100%", height: "100%" }} />
      </div>
      <div className="share-3d-bar">
        <button className="small" disabled={loading} onClick={fit} data-testid="share-2d-fit">
          {t("share.page.fit")}
        </button>
        {modelSpaceUrl && (
          <label className="small share-2d-toggle">
            <input type="checkbox" checked={modelOnly} onChange={(e) => setModelOnly(e.target.checked)} /> {t("share.page.modelSpaceOnly")}
          </label>
        )}
        <button className="small" onClick={() => setBg((b) => (b === "dark" ? "light" : "dark"))}>
          {bg === "dark" ? t("share.page.lightBackground") : t("share.page.darkBackground")}
        </button>
      </div>
      {loading && (
        <div className="share-3d-progress" role="status">
          {t("share.page.drawingLoading")}
        </div>
      )}
    </div>
  );
}
