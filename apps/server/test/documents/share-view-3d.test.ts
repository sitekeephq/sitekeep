/**
 * Viewing a shared model in 3D and a shared drawing in 2D (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * POST /public/shares/preview opens a short view session over exactly one version's viewer data (the model's
 * Fragments and Revit views, the drawing's prebuilt 2D scene), and GET /public/shares/session/:s/:part serves it
 * after checking the link again (expiry, revocation, password, the link's own items, the security class). The
 * original file is never served; nothing is converted from here; it counts as seen, never as downloaded.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import type { IfcSummary } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, fileVersions, jobs as jobsTable, shareLinks, users, versionPreviews } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { VIEW_SESSION_MS, VIEW_SESSION_REQUESTS } from "../../src/modules/documents/share-public.js";

const PW = "Sifre-1234567";
const FRAG = Buffer.from("FRAGMENTS-OF-THE-MODEL");
const VIEWS = JSON.stringify({ schema: "rvt-rs/revit-views/1", default: "v1", views: [] });
const SCENE = Buffer.from("7DSCENE1-full-scene");
const SCENE_MODEL = Buffer.from("7DSCENE1-model-space");
const ORIGINAL_IFC = "ISO-10303-21; ORIGINAL MODEL";
const ORIGINAL_DXF = "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-share3d-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@s3d.test", name: "admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.useRealTimers();
});

const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
const tokenOf = (url: string) => url.split("#")[1]!;

describe("viewing a shared model in 3D and a drawing in 2D", () => {
  let admin: string;
  let pid: string;
  let folderId: string;
  let ifcId: string;
  let dxfId: string;
  let dwgId: string;
  let pendingIfcId: string;
  const P = () => `/projects/${pid}`;

  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie: admin }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? safe(res.body) : null };
  };
  const preview = async (ip: string, token: string, itemId: string, password?: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/public/shares/preview", remoteAddress: ip, payload: { token, itemId, password } });
    return { status: res.statusCode, body: safe(res.body) };
  };
  const get = (url: string, ip: string) => app.inject({ method: "GET", url, remoteAddress: ip });
  const share = async (versionIds: string[], extra: Record<string, unknown> = {}) => {
    const res = await call("POST", `${P()}/shares`, { versionIds, title: "3B", ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { id: res.body.links[0].id as string, token: tokenOf(res.body.links[0].url) };
  };
  const viewed = async (shareId: string) =>
    (await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.viewed"))).filter((a) => (a.details as { shareId?: string }).shareId === shareId);

  async function upload(name: string, data: Uint8Array | string, folder = folderId): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([data]), name);
    const req = new Request("http://x", { method: "POST", body: form });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1${P()}/folders/${folder}/files`,
      headers: { cookie: admin, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    const fileId = res.json().results[0].fileId as string;
    return (await call("GET", `${P()}/files/${fileId}`)).body.latest.id;
  }

  /** The model converted: its Fragments (and a Revit views list) stored as the job queue would. */
  async function modelReady(versionId: string, views = true) {
    const frag = await storage.putBytes(FRAG, `projects/${pid}/derivatives`);
    const list = views ? await storage.putBytes(Buffer.from(VIEWS), `projects/${pid}/derivatives`) : null;
    const summary = { schema: "IFC4", projectName: null, elementCount: 1, byClass: {}, ...(list && { source: { format: "rvt", tool: "rvt-rs", viewsKey: list.key } }) } as IfcSummary;
    await handle.db.update(fileVersions).set({ derivativeStatus: "ready", derivativeKey: frag.key, ifcSummary: summary }).where(eq(fileVersions.id, versionId));
  }

  /** The drawing's DXF and its 2D scene (full and model space only) ready. */
  async function drawingReady(versionId: string, sceneFormat = 2) {
    await handle.db.delete(versionPreviews).where(eq(versionPreviews.versionId, versionId));
    const full = await storage.putBytes(gzipSync(SCENE), `projects/${pid}/previews`);
    const model = await storage.putBytes(gzipSync(SCENE_MODEL), `projects/${pid}/previews`);
    const dxf = await storage.putBytes(Buffer.from(ORIGINAL_DXF), `projects/${pid}/previews`);
    await handle.db.insert(versionPreviews).values([
      { versionId, kind: "dxf", status: "ready", storageKey: dxf.key, meta: { cad: { normalize: { wipeoutBelow: ["WIPE"] } } } as never },
      {
        versionId,
        kind: "scene",
        status: "ready",
        storageKey: full.key,
        meta: {
          sceneModelKey: model.key,
          scene: { bytes: SCENE.length, gzBytes: 1, model: { bytes: SCENE_MODEL.length, gzBytes: 1 }, batches: 1, layers: 1, timings: { parse: 0, build: 0, encode: 0 }, format: sceneFormat },
        },
      },
    ]);
  }

  it("sets up a project with a model, a DXF, a DWG and a model still converting", async () => {
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@s3d.test", password: PW } });
    admin = `cde_session=${login.cookies.find((c) => c.name === "cde_session")!.value}`;
    const p = await call("POST", "/projects", { code: "S3D", name: "3B" });
    pid = p.body.id;
    folderId = (await call("GET", `${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    ifcId = await upload("bina.ifc", ORIGINAL_IFC);
    dxfId = await upload("plan.dxf", ORIGINAL_DXF);
    dwgId = await upload("kesit.dwg", "AC1032 not really a dwg");
    pendingIfcId = await upload("yeni.ifc", ORIGINAL_IFC);
    await modelReady(ifcId);
    await drawingReady(dxfId);
    await handle.db.update(fileVersions).set({ derivativeStatus: "processing" }).where(eq(fileVersions.id, pendingIfcId));
  });

  it("lists what View opens with each item of the link", async () => {
    const { token } = await share([ifcId, dxfId, dwgId]);
    const res = await app.inject({ method: "POST", url: "/api/v1/public/shares/open", remoteAddress: "10.8.0.1", payload: { token } });
    const items = res.json().items as { id: string; view: string | null }[];
    expect(items.find((i) => i.id === ifcId)!.view).toBe("model");
    expect(items.find((i) => i.id === dxfId)!.view).toBe("drawing");
    expect(items.find((i) => i.id === dwgId)!.view).toBe("drawing");
  });

  it("shows a ready model through a view session: the Fragments and the Revit views, seen once, never downloaded", async () => {
    const { id, token } = await share([ifcId]);
    const r = await preview("10.8.1.1", token, ifcId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "ready", kind: "model" });
    expect(r.body.url).toMatch(/^\/api\/v1\/public\/shares\/session\/[\w-]{43}\/model$/);
    expect(r.body.viewsUrl).toBe(r.body.url.replace(/model$/, "views"));
    expect(Date.parse(r.body.expiresAt) - Date.now()).toBeGreaterThan(VIEW_SESSION_MS - 60_000);

    const model = await get(r.body.url, "10.8.1.1");
    expect(model.statusCode).toBe(200);
    expect(model.rawPayload.equals(FRAG)).toBe(true);
    expect(model.rawPayload.toString()).not.toContain("ORIGINAL");
    expect(model.headers["cache-control"]).toBe("no-store");
    expect(model.headers["content-type"]).toBe("application/octet-stream");
    expect(model.headers["content-disposition"]).toMatch(/^inline;.*bina\.frag/);
    expect(model.headers["x-decoded-length"]).toBe(String(FRAG.length));
    // More than one request in a session (the viewer, a reload of the model).
    const views = await get(r.body.viewsUrl, "10.8.1.1");
    expect(views.statusCode).toBe(200);
    expect(views.json()).toMatchObject({ schema: "rvt-rs/revit-views/1" });
    expect((await get(r.body.url, "10.8.1.1")).statusCode).toBe(200);
    // A model session does not serve a scene.
    expect((await get(r.body.url.replace(/model$/, "scene"), "10.8.1.1")).statusCode).toBe(404);

    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id));
    expect(row!.downloadCount).toBe(0);
    expect(row!.lastDownloadAt).toBeNull();
    expect(row!.firstSeenAt).not.toBeNull();
    const audits = await viewed(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.details).toMatchObject({ name: "bina.ifc", version: 1, viewer: "model" });
    expect((await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.downloaded"))).length).toBe(0);
  });

  it("shows a model without a views list, and says so when there is none", async () => {
    const other = await upload("ikinci.ifc", ORIGINAL_IFC);
    await modelReady(other, false);
    const { token } = await share([other]);
    const r = await preview("10.8.1.5", token, other);
    expect(r.body.status).toBe("ready");
    expect(r.body.viewsUrl).toBeUndefined();
    expect((await get(r.body.url.replace(/model$/, "views"), "10.8.1.5")).statusCode).toBe(404);
    expect((await get(r.body.url, "10.8.1.5")).statusCode).toBe(200);
  });

  it("shows a drawing through its 2D scene (full and model space), never the DWG or the DXF", async () => {
    const { id, token } = await share([dxfId]);
    const r = await preview("10.8.2.1", token, dxfId);
    expect(r.body).toMatchObject({ status: "ready", kind: "drawing", wipeoutBelow: ["WIPE"] });
    expect(r.body.url).toMatch(/\/session\/[\w-]{43}\/scene$/);
    expect(r.body.modelSpaceUrl).toBe(`${r.body.url}-model`);
    const scene = await get(r.body.url, "10.8.2.1");
    expect(scene.statusCode).toBe(200);
    expect(scene.headers["content-encoding"]).toBe("gzip");
    expect(scene.headers["x-scene-bytes"]).toBe(String(SCENE.length));
    expect(scene.headers["content-disposition"]).toContain("plan.7dscene");
    expect(scene.rawPayload.toString()).not.toContain("SECTION");
    const modelSpace = await get(r.body.modelSpaceUrl, "10.8.2.1");
    expect(modelSpace.statusCode).toBe(200);
    // A drawing session does not serve a model.
    expect((await get(r.body.url.replace(/scene$/, "model"), "10.8.2.1")).statusCode).toBe(404);
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id));
    expect(row!.downloadCount).toBe(0);
    expect(row!.firstSeenAt).not.toBeNull();
    const audits = await viewed(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.details).toMatchObject({ name: "plan.dxf", viewer: "drawing" });
  });

  it("a drawing or model not ready: being prepared or not available, and nothing is converted from the link", async () => {
    const { token } = await share([dwgId, pendingIfcId]);
    const before = (await handle.db.select().from(jobsTable)).length;
    // DWG: its DXF is queued from the upload (pending) → being prepared.
    await handle.db.delete(versionPreviews).where(eq(versionPreviews.versionId, dwgId));
    await handle.db.insert(versionPreviews).values({ versionId: dwgId, kind: "dxf", status: "processing" });
    expect((await preview("10.8.3.1", token, dwgId)).body).toEqual({ status: "pending", kind: "drawing" });
    // The DXF is there but no scene (older version): not shown; the DXF is not served instead.
    await handle.db.update(versionPreviews).set({ status: "ready", storageKey: "x" }).where(eq(versionPreviews.versionId, dwgId));
    expect((await preview("10.8.3.1", token, dwgId)).body).toEqual({ status: "none", kind: "drawing" });
    // A scene of an older format is not shown either.
    await drawingReady(dwgId, 1);
    expect((await preview("10.8.3.1", token, dwgId)).body).toEqual({ status: "none", kind: "drawing" });
    // The conversion failed.
    await handle.db.update(versionPreviews).set({ status: "failed" }).where(eq(versionPreviews.versionId, dwgId));
    expect((await preview("10.8.3.1", token, dwgId)).body).toEqual({ status: "none", kind: "drawing" });
    // A model still converting, then failed.
    expect((await preview("10.8.3.1", token, pendingIfcId)).body).toEqual({ status: "pending", kind: "model" });
    await handle.db.update(fileVersions).set({ derivativeStatus: "failed" }).where(eq(fileVersions.id, pendingIfcId));
    expect((await preview("10.8.3.1", token, pendingIfcId)).body).toEqual({ status: "none", kind: "model" });
    // Ready in the database but gone from the storage: not available.
    await handle.db.update(fileVersions).set({ derivativeStatus: "ready", derivativeKey: "projects/none/missing.frag" }).where(eq(fileVersions.id, pendingIfcId));
    expect((await preview("10.8.3.1", token, pendingIfcId)).body).toEqual({ status: "none", kind: "model" });
    expect((await handle.db.select().from(jobsTable)).length).toBe(before);
  });

  it("never opens a file that is not in the link, nor another version of it", async () => {
    const { token } = await share([ifcId]);
    expect((await preview("10.8.4.1", token, dxfId)).status).toBe(404);
    const v2 = await upload("bina.ifc", ORIGINAL_IFC);
    await modelReady(v2);
    expect(v2).not.toBe(ifcId);
    expect((await preview("10.8.4.1", token, v2)).status).toBe(404);
    // A session cannot be pointed at another version: the address names no version at all.
    const r = await preview("10.8.4.1", token, ifcId);
    expect((await get(r.body.url.replace(/\/model$/, `/${v2}`), "10.8.4.1")).statusCode).toBe(404);
  });

  it("refuses expired and revoked links, and ends a session when the link is revoked, expires or changes password", async () => {
    const expired = await share([ifcId]);
    const live = await preview("10.8.5.1", expired.token, ifcId);
    await handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, expired.id));
    expect((await preview("10.8.5.1", expired.token, ifcId)).status).toBe(404);
    expect((await get(live.body.url, "10.8.5.1")).statusCode).toBe(404);

    const revoked = await share([dxfId]);
    const r = await preview("10.8.5.2", revoked.token, dxfId);
    expect((await get(r.body.url, "10.8.5.2")).statusCode).toBe(200);
    expect((await call("DELETE", `${P()}/shares/${revoked.id}`)).status).toBe(200);
    expect((await preview("10.8.5.2", revoked.token, dxfId)).status).toBe(404);
    expect((await get(r.body.url, "10.8.5.2")).statusCode).toBe(404);
    expect((await get(r.body.modelSpaceUrl, "10.8.5.2")).statusCode).toBe(404);

    const pw = await share([ifcId], { password: "gizli-parola-9" });
    const s = await preview("10.8.5.3", pw.token, ifcId, "gizli-parola-9");
    expect((await get(s.body.url, "10.8.5.3")).statusCode).toBe(200);
    await handle.db.update(shareLinks).set({ passwordHash: await hashPassword("yeni-parola-99") }).where(eq(shareLinks.id, pw.id));
    expect((await get(s.body.url, "10.8.5.3")).statusCode).toBe(404);

    const unknown = await get(`/api/v1/public/shares/session/${"A".repeat(43)}/model`, "10.8.5.4");
    expect(unknown.statusCode).toBe(404);
  });

  it("needs the password of a protected link", async () => {
    const { token } = await share([ifcId, dxfId], { password: "gizli-parola-9" });
    expect((await preview("10.8.6.1", token, ifcId)).status).toBe(401);
    expect((await preview("10.8.6.1", token, dxfId, "yanlis-parola")).status).toBe(401);
    expect((await preview("10.8.6.1", token, ifcId, "gizli-parola-9")).body.status).toBe("ready");
    expect((await preview("10.8.6.1", token, dxfId, "gizli-parola-9")).body.status).toBe("ready");
  });

  it("a session ends after fifteen minutes and after a few requests", async () => {
    const { token } = await share([ifcId]);
    const r = await preview("10.8.7.1", token, ifcId);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + VIEW_SESSION_MS + 1000 });
    expect((await get(r.body.url, "10.8.7.1")).statusCode).toBe(404);
    vi.useRealTimers();

    const s = await preview("10.8.7.2", token, ifcId);
    for (let i = 0; i < VIEW_SESSION_REQUESTS; i++) expect((await get(s.body.url, "10.8.7.2")).statusCode).toBe(200);
    expect((await get(s.body.url, "10.8.7.2")).statusCode).toBe(404);
  });

  it("security class: refused as a download is refused; a watermarked class is not shown in 3D or 2D", async () => {
    // A link whose maker may no longer share the file (not a member any more); the file raised to Kurum İçi.
    const outsider = (await handle.db.insert(users).values({ email: "out@s3d.test", name: "out", passwordHash: await hashPassword(PW) }).returning())[0]!;
    const raised = await upload("kurum.ifc", ORIGINAL_IFC);
    await modelReady(raised);
    const link = await share([raised, ifcId]);
    await handle.db.update(shareLinks).set({ createdBy: outsider.id }).where(eq(shareLinks.id, link.id));
    // Open class: still shown.
    const open = await preview("10.8.8.1", link.token, ifcId);
    expect(open.body.status).toBe("ready");
    const before = await preview("10.8.8.1", link.token, raised);
    expect(before.body.status).toBe("ready");
    const fileId = (await handle.db.select().from(fileVersions).where(eq(fileVersions.id, raised)))[0]!.fileId;
    expect((await call("PATCH", `${P()}/files/${fileId}`, { securityClass: "internal" })).status).toBe(200);
    const refused = await preview("10.8.8.1", link.token, raised);
    expect(refused.status).toBe(404);
    // The download is refused the same way, and a session opened before ends.
    const ticket = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.8.8.1", payload: { token: link.token, itemId: raised } });
    expect((await get(ticket.json().url, "10.8.8.1")).statusCode).toBe(404);
    expect((await get(before.body.url, "10.8.8.1")).statusCode).toBe(404);
    expect((await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.refused"))).length).toBeGreaterThan(0);

    // Hassas asks for a watermark: the PDF is stamped, but a model or a drawing cannot be, so they are not shown.
    const secret = await call("POST", `${P()}/folders`, { parentId: folderId, name: "Hassas", securityClass: "sensitive" });
    expect(secret.status).toBe(200);
    const model = await upload("hassas.ifc", ORIGINAL_IFC, secret.body.id);
    const drawing = await upload("hassas.dxf", ORIGINAL_DXF, secret.body.id);
    await modelReady(model);
    await drawingReady(drawing);
    const res = await call("POST", `${P()}/shares`, { versionIds: [model, drawing], title: "Hassas", recipients: [{ name: "Ayşe Dış" }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const token = tokenOf(res.body.links[0].url);
    expect((await preview("10.8.8.2", token, model)).body).toEqual({ status: "none", kind: "model", reason: "watermark" });
    expect((await preview("10.8.8.2", token, drawing)).body).toEqual({ status: "none", kind: "drawing", reason: "watermark" });

    // A file raised to Hassas after a session began: the session ends.
    const plain = await upload("sonra.dxf", ORIGINAL_DXF);
    await drawingReady(plain);
    const later = await share([plain]);
    const s = await preview("10.8.8.3", later.token, plain);
    expect((await get(s.body.url, "10.8.8.3")).statusCode).toBe(200);
    const plainFile = (await handle.db.select().from(fileVersions).where(eq(fileVersions.id, plain)))[0]!.fileId;
    expect((await call("PATCH", `${P()}/files/${plainFile}`, { securityClass: "sensitive" })).status).toBe(200);
    expect((await get(s.body.url, "10.8.8.3")).statusCode).toBe(404);
    const rows = await handle.db.select().from(versionPreviews).where(and(eq(versionPreviews.versionId, plain), eq(versionPreviews.kind, "scene")));
    expect(rows).toHaveLength(1);
  });

  it("unknown session addresses count against the address like unknown keys", async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await get(`/api/v1/public/shares/session/${"B".repeat(42)}${i % 10}/scene`, "10.8.9.1")).statusCode;
    expect(last).toBe(429);
  });
});
