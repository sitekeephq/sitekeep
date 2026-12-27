/**
 * The 3D views of the open Revit models (Connect 0.15.0, server model/revit-views.ts): handed to the viewer
 * (`ViewerEngine.setRevitViews`), which opens each model in the view chosen in Revit (the first 3D view of the
 * Publish Settings, else the Starting View if it is 3D, else `{3D}`: its hidden elements and categories) and offers
 * the "Revit views" picker in the visibility panel. Only versions whose summary names a list are asked; IFC uploads
 * and models converted before have none and show every element as before.
 *
 * The default view's camera is taken only when one model is open and nothing else places the camera (an issue, a
 * viewpoint, a saved view, a model set, a clash, a comparison or a selection in the address).
 */
import { useEffect, useRef } from "react";
import { parseRevitViews, type ViewerEngine } from "@sitekeephq/bim-viewer";
import { get } from "../../../shared/api/client";

export interface RevitViewsModel {
  /** Shown in the picker when several models are open (file name). */
  label: string | null;
  /** The version's summary names a views list (ifcSummary.source.viewsKey). */
  hasViews: boolean;
}

export function useRevitViews(
  projectId: string,
  engine: ViewerEngine | null,
  loaded: string[],
  modelOf: (id: string) => RevitViewsModel | null,
  placedElsewhere: boolean,
): void {
  // Version ids asked for (or being asked) while open.
  const asked = useRef(new Set<string>());
  const latest = useRef({ modelOf, placedElsewhere, loaded });
  latest.current = { modelOf, placedElsewhere, loaded };
  // Known once the model list has arrived: a model loaded before it is asked when it comes.
  const known = loaded.map((id) => (modelOf(id) ? "1" : "0")).join("");
  useEffect(() => {
    if (!engine) return;
    for (const id of [...asked.current]) {
      if (loaded.includes(id)) continue;
      asked.current.delete(id);
      void engine.setRevitViews(id, null);
    }
    for (const id of loaded) {
      if (asked.current.has(id)) continue;
      const model = latest.current.modelOf(id);
      if (!model) continue;
      asked.current.add(id);
      if (!model.hasViews) continue;
      get<unknown>(`/projects/${projectId}/versions/${id}/views`).then(
        (json) => {
          if (!asked.current.has(id)) return;
          const data = parseRevitViews(json);
          if (!data) return;
          const now = latest.current;
          const camera = now.loaded.length === 1 && !now.placedElsewhere;
          void engine.setRevitViews(id, data, { label: model.label, camera });
        },
        // Without the list the model shows every element, as before.
        () => asked.current.delete(id),
      );
    }
  }, [projectId, engine, loaded, known]);
  useEffect(() => () => asked.current.clear(), [engine]);
}
