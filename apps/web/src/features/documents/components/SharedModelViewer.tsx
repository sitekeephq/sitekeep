/**
 * A shared model in 3D on the page behind an external link (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * the in-app viewer engine (@sitekeephq/bim-viewer), read-only and without project data: orbit, zoom, Fit, the model
 * tree and the properties of the element picked, and for a Revit model its 3D views (it opens in the view chosen
 * in Revit). The model comes from the view session's address (the Fragments only, never the original file). Its
 * own lazy chunk: the share page loads it only when View is clicked on a model.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ViewerEngine, parseRevitViews, setViewerLanguage, type LoadProgress, type RevitViewsRow, type SelectedItem } from "@sitekeephq/bim-viewer";
import { ModelTreePanel, PropertiesPanel } from "@sitekeephq/bim-viewer/react";
import "@sitekeephq/bim-viewer/tools.css";
import { labelEntries } from "../../../i18n";
import "./shared-viewers.css";

const MODEL_ID = "shared";

function classLabel(category: string): string {
  const cls = category.replace(/(standardcase|elementedcase)$/i, "");
  const hit = labelEntries("ifcClass").find(([k]) => k.toLowerCase() === cls.toLowerCase());
  const text = hit ? hit[1] : cls.replace(/^Ifc/i, "");
  return text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text;
}

export default function SharedModelViewer({ url, viewsUrl, name, onError }: { url: string; viewsUrl?: string; name: string; onError(message: string): void }) {
  const { t, i18n } = useTranslation(["documents"]);
  setViewerLanguage(i18n.language);
  const host = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<ViewerEngine | null>(null);
  const [progress, setProgress] = useState<LoadProgress | null>({ stage: "downloading", percent: 0 });
  const [selected, setSelected] = useState<SelectedItem | null>(null);
  const [tree, setTree] = useState(false);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [views, setViews] = useState<RevitViewsRow | null>(null);

  useEffect(() => {
    let disposed = false;
    let instance: ViewerEngine | null = null;
    let offRevit: (() => void) | undefined;
    (async () => {
      try {
        instance = await ViewerEngine.create(host.current!);
        if (disposed) return instance.dispose();
        instance.onSelect = setSelected;
        // Browser tests read the engine.
        if (navigator.webdriver) (window as unknown as { __skSharedViewer?: ViewerEngine }).__skSharedViewer = instance;
        offRevit = instance.onRevitViewsChange(() => setViews(instance?.revitViews()[0] ?? null));
        setEngine(instance);
        // The Revit views first, so the model opens in the view chosen in Revit; without them every element shows.
        if (viewsUrl) {
          const res = await fetch(viewsUrl, { credentials: "omit", cache: "no-store" }).catch(() => null);
          const data = res?.ok ? parseRevitViews(await res.json().catch(() => null)) : null;
          if (data && !disposed) await instance.setRevitViews(MODEL_ID, data, { label: name, camera: true });
        }
        await instance.load(MODEL_ID, url, (_pct, p) => !disposed && setProgress(p.stage === "ready" ? null : p));
        if (disposed) return;
        if (!viewsUrl) await instance.fit();
        setLoaded([...instance.loadedIds]);
      } catch (e) {
        if (!disposed) onError((e as Error).message);
      }
    })();
    return () => {
      disposed = true;
      offRevit?.();
      instance?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, viewsUrl]);

  return (
    <div className="share-3d" data-testid="share-viewer-model" data-loaded={loaded.length > 0 ? "true" : "false"}>
      <div className="share-3d-canvas" ref={host} />
      <div className="share-3d-bar">
        <button className="small" disabled={!loaded.length} onClick={() => void engine?.fit()} data-testid="share-3d-fit">
          {t("share.page.fit")}
        </button>
        <button className={`small${tree ? " primary" : ""}`} disabled={!loaded.length} onClick={() => setTree((v) => !v)}>
          {t("share.page.modelTree")}
        </button>
        {views && views.views.length > 0 && (
          <select
            className="small"
            aria-label={t("share.page.revitView")}
            value={views.active === null ? "" : String(views.active)}
            onChange={(e) => void engine?.setRevitView(views.modelId, e.target.value === "" ? null : Number(e.target.value), { camera: true })}
            data-testid="share-3d-revit-view"
          >
            {views.views.map((v) => (
              <option key={v.id} value={String(v.id)}>
                {v.name}
              </option>
            ))}
            <option value="">{t("share.page.allElements")}</option>
          </select>
        )}
      </div>
      {progress && (
        <div className="share-3d-progress" role="status">
          {t(`share.page.modelStage.${progress.stage}`)} {Math.round(progress.percent)}%
        </div>
      )}
      {tree && (
        <aside className="share-3d-panel left">
          <ModelTreePanel engine={engine} loadedIds={loaded} classLabel={classLabel} onClose={() => setTree(false)} />
        </aside>
      )}
      {selected && (
        <aside className="share-3d-panel right">
          <PropertiesPanel selected={selected} classLabel={classLabel} onClose={() => void engine?.highlighter.clear("select")} onFocus={() => void engine?.focusSelection()} />
        </aside>
      )}
    </div>
  );
}
