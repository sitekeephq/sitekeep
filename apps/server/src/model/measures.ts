/**
 * Volume and measures of model elements (#207 P3: "volume measurement"): POST /projects/:pid/versions/:vid/measures
 * with GlobalIds → per element the volume and one-side area measured from its mesh, its axis length and its
 * oriented box (the core quantity index, docs/features/QUANTITIES.md), plus the totals. Same access as the
 * viewer (folder permissions of the model); 409 while the index is being built.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ElementMeasuresDto } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { ifcVersion, versionModelIndex } from "./service.js";

const body = z.object({ guids: z.array(z.string().trim().min(1).max(64)).min(1).max(5000) });

export async function measureRoutes(api: FastifyInstance, deps: AppDeps) {
  const { db, storage } = deps;
  api.post<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/measures", async (req): Promise<ElementMeasuresDto> => {
    const v = await ifcVersion(db, req.params.pid, req.params.vid, req.user!);
    const { guids } = body.parse(req.body);
    const { index } = await versionModelIndex({ db, storage, queue: deps.jobs }, v, { detail: true });
    const elements: ElementMeasuresDto["elements"] = [];
    const total = { volume: 0, area: 0, length: 0, measured: 0 };
    for (const guid of [...new Set(guids)]) {
      const m = index.measure(guid);
      if (!m) {
        elements.push({ guid, volume: null, area: null, length: null, box: null });
        continue;
      }
      elements.push({ guid, volume: m.volume, area: m.area, length: m.length, box: m.obb });
      total.measured++;
      total.volume += m.volume ?? 0;
      total.area += m.area ?? 0;
      total.length += m.length ?? 0;
    }
    return { versionId: v.version.id, measured: index.hasMeasures, elements, total };
  });
}
