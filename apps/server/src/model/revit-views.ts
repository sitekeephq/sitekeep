/**
 * The 3D views of a converted model (Revit, Connect 0.15.0 with rvt-rs `--views-json`): which view the model opens
 * with (the first 3D view of the Publish Settings, else the Starting View if it is 3D, else `{3D}`), and for each view
 * its camera and the GlobalIds of the elements it hides. The converter writes the list beside the IFC; the job queue
 * stores it with the model (`ifcSummary.source.viewsKey`). The viewer applies it on one complete model, so switching
 * views needs no new conversion.
 *
 * GET /projects/:pid/versions/:vid/views → the stored list as the converter wrote it (schema `rvt-rs/revit-views/1`);
 * 404 when the version has none (IFC uploads, models converted before Connect 0.15.0).
 */
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app/deps.js";
import { notFound } from "../core/platform/http.js";
import { msg } from "../i18n/index.js";
import { ifcVersion } from "./service.js";

export async function revitViewsRoutes(api: FastifyInstance, deps: AppDeps) {
  const { db, storage } = deps;
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/views", async (req, reply) => {
    const v = await ifcVersion(db, req.params.pid, req.params.vid, req.user!);
    const key = v.version.ifcSummary?.source?.viewsKey;
    if (!key || !(await storage.exists(key))) throw notFound(msg("model:entities.revitViews"));
    // A new conversion stores a new file under a new key, so the key is the version of the list.
    const etag = `"${key.replace(/[^\w.-]/g, "_")}"`;
    reply.header("Cache-Control", "private, no-cache");
    reply.header("ETag", etag);
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    reply.header("Content-Type", "application/json; charset=utf-8");
    return reply.send(storage.get(key));
  });
}
