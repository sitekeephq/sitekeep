/**
 * File thumbnails of models and drawings (docs/features/VIEWERS.md#file-thumbnails): drawn on the CPU after the
 * conversion (models) or the 2D scene (drawings), served by GET …/versions/:vid/thumbnail, made lazily for older
 * versions and by the start-up backfill. IFC and DXF test fixtures only.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { jobs as jobsTable, users, versionPreviews } from "../../src/db/schema.js";
import { JobQueue, wasmDir } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { buildScenes } from "../../src/previews/scene-worker.js";
import { FILE_THUMB_JOB, buildFileThumbnail, fileThumbSource, modelThumbMaxBytes, queueFileThumbnailBackfill } from "../../src/previews/file-thumbnails.js";
import { MeshBudget, THUMB_HEIGHT, THUMB_WIDTH, drawScene, drawingThumbnail, modelThumbnail, pictureFrame, rasterizeModel, readScene, type ThumbMesh } from "../../src/previews/thumb-worker.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, "../fixtures");
const IFC = readFileSync(path.join(FIXTURES, "coord-arch.ifc"));
const DXF = readFileSync(path.join(FIXTURES, "cad/rebar-sheet.dxf"));
const PW = "Sifre-1234567";

/** Pixels of an encoded picture (RGBA). */
async function pixels(bytes: Uint8Array): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const img = await loadImage(Buffer.from(bytes));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return { data: ctx.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
}
const isWebp = (b: Uint8Array) => Buffer.from(b.subarray(0, 4)).toString("latin1") === "RIFF" && Buffer.from(b.subarray(8, 12)).toString("latin1") === "WEBP";

/** An axis-aligned box as 12 triangles. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Float32Array {
  const c = (i: number) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  const faces = [
    [0, 1, 3, 2],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 2, 6, 4],
    [1, 3, 7, 5],
  ];
  const out: number[] = [];
  for (const [a, b, cc, d] of faces) out.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return Float32Array.from(out);
}
const mesh = (tris: Float32Array, color: ThumbMesh["color"] = [0.8, 0.8, 0.8, 1]): ThumbMesh => {
  const b = new MeshBudget();
  b.add(tris, color);
  return b.meshes[0]!;
};

describe("drawing on the CPU", () => {
  it("draws a model with a transparent background, framed on its main body", () => {
    const r = rasterizeModel([mesh(box(0, 0, 0, 10, 3, 4)), mesh(box(2, 3, 1, 4, 6, 3), [0.8, 0.2, 0.2, 1])])!;
    expect(r.drawn).toBeGreaterThan(10);
    const alpha = (x: number, y: number) => r.rgba[(y * THUMB_WIDTH + x) * 4 + 3]!;
    expect(alpha(0, 0)).toBe(0);
    expect(alpha(THUMB_WIDTH / 2, THUMB_HEIGHT / 2)).toBe(255);
    let red = 0;
    for (let i = 0; i < r.rgba.length; i += 4) if (r.rgba[i + 3]! > 0 && r.rgba[i]! > r.rgba[i + 1]! + 40) red++;
    expect(red).toBeGreaterThan(100);
  });

  it("leaves a stray element far away out of the frame, keeps one nearby", () => {
    const body = Array.from({ length: 40 }, (_, i) => [i % 8, Math.floor(i / 8)]).flat();
    expect(pictureFrame([...body, 9, 6])).toMatchObject({ minX: 0, maxX: 9, maxY: 6 });
    const far = pictureFrame([...body, 5000, 5000])!;
    expect(far.maxX).toBeLessThan(10);
  });

  it("keeps the largest elements when a model has too many triangles", () => {
    const b = new MeshBudget(100);
    for (let i = 0; i < 20; i++) b.add(box(0, 0, 0, 1 + i, 1, 1), [1, 1, 1, 1]);
    expect(b.skipped).toBeGreaterThan(0);
    expect(Math.min(...b.meshes.map((m) => m.box[3]))).toBeGreaterThan(5);
    // Invisible (fully transparent) and empty pieces are not kept.
    const before = b.meshes.length;
    b.add(box(0, 0, 0, 50, 1, 1), [1, 1, 1, 0]);
    b.add(new Float32Array(3), [1, 1, 1, 1]);
    expect(b.meshes.length).toBe(before);
  });

  it("draws an IFC from its meshes (web-ifc)", async () => {
    const r = await modelThumbnail({ ifcPath: path.join(FIXTURES, "coord-arch.ifc"), wasmDir: wasmDir() });
    expect(isWebp(r.image)).toBe(true);
    expect(r).toMatchObject({ width: THUMB_WIDTH, height: THUMB_HEIGHT, skipped: 0 });
    const p = await pixels(r.image);
    let covered = 0;
    for (let i = 3; i < p.data.length; i += 4) if (p.data[i]! > 200) covered++;
    expect(covered / (p.width * p.height)).toBeGreaterThan(0.05);
  });

  it("draws a drawing's 2D scene on white, model space first, hidden layers left out", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "sk-thumb-"));
    try {
      const out = path.join(dir, "s.gz");
      const model = path.join(dir, "m.gz");
      await buildScenes({ task: "scene", inputPath: path.join(FIXTURES, "cad/rebar-sheet.dxf"), encoding: "utf-8", outputPath: out, modelOutputPath: model });
      const r = await drawingThumbnail({ scenes: [{ path: out, modelSpace: false }] });
      expect(isWebp(r.image)).toBe(true);
      const p = await pixels(r.image);
      let dark = 0;
      for (let i = 0; i < p.data.length; i += 4) if (p.data[i]! < 128 && p.data[i + 1]! < 128) dark++;
      expect(p.data[3]).toBe(255);
      expect([p.data[0], p.data[1], p.data[2]]).toEqual([255, 255, 255]);
      expect(dark).toBeGreaterThan(200);

      // Every layer turned off: nothing to draw.
      const scene = readScene(gunzipSync(readFileSync(out)));
      const fix = (c: number) => c;
      expect(drawScene(scene, fix)!.drawn).toBeGreaterThan(0);
      expect(drawScene({ ...scene, layers: scene.layers.map((l) => ({ ...l, off: true })) }, fix)).toBeNull();
      await expect(drawingThumbnail({ scenes: [] })).rejects.toThrow(/nothing to draw/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("knows which files get one", () => {
    expect(fileThumbSource("Mimari.IFC")).toBe("model");
    expect(fileThumbSource("Kat.dwg")).toBe("drawing");
    expect(fileThumbSource("Kat.dxf")).toBe("drawing");
    expect(fileThumbSource("Pafta.pdf")).toBeNull();
    expect(fileThumbSource("Rapor.docx")).toBeNull();
    expect(modelThumbMaxBytes({ CDE_MODEL_THUMB_MAX_MB: "0" })).toBe(0);
  });
});

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;
let jobs: JobQueue;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-filethumb-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values([
    { email: "admin@ft.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true },
    { email: "other@ft.test", name: "Other", passwordHash: await hashPassword(PW) },
  ]);
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

describe("file thumbnail API", () => {
  let cookie: string;
  let pid: string;
  let folderId: string;
  const get = (url: string, headers: Record<string, string> = {}, as = cookie) => app.inject({ method: "GET", url: `/api/v1${url}`, headers: { cookie: as, ...headers } });
  const thumbUrl = (vid: string) => `/projects/${pid}/versions/${vid}/thumbnail`;
  const upload = async (name: string, data: Buffer): Promise<string> => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(data)]), name);
    const req = new Request("http://x", { method: "POST", body: form });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${pid}/folders/${folderId}/files`,
      headers: { cookie, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    const fileId = res.json().results[0].fileId as string;
    return (await get(`/projects/${pid}/files/${fileId}`)).json().latest.id as string;
  };
  const row = async (vid: string) => {
    const [r] = await handle.db.select().from(versionPreviews).where(and(eq(versionPreviews.versionId, vid), eq(versionPreviews.kind, "thumb")));
    return r;
  };
  const dropRow = (vid: string) => handle.db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, vid), eq(versionPreviews.kind, "thumb")));

  let ifcVid: string;
  let dxfVid: string;

  beforeAll(async () => {
    cookie = await login("admin@ft.test");
    const p = await app.inject({ method: "POST", url: "/api/v1/projects", headers: { cookie }, payload: { code: "THB", name: "Küçük resim", template: "empty" } });
    pid = p.json().id;
    const f = await app.inject({ method: "POST", url: `/api/v1/projects/${pid}/folders`, headers: { cookie }, payload: { parentId: p.json().rootFolderId, name: "Modeller" } });
    folderId = f.json().id;
  });

  it("makes a model's picture after its conversion, and serves it with an ETag", async () => {
    ifcVid = await upload("Mimari.ifc", IFC);
    // While the model converts: 202, being made.
    const early = await get(thumbUrl(ifcVid));
    expect(early.statusCode).toBe(202);
    expect(early.json()).toMatchObject({ status: "pending" });
    await jobs.drain();
    const r = await row(ifcVid);
    expect(r).toMatchObject({ status: "ready", meta: { fileThumb: { source: "model", width: THUMB_WIDTH, height: THUMB_HEIGHT } } });
    const res = await get(thumbUrl(ifcVid));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/webp");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(isWebp(res.rawPayload)).toBe(true);
    expect(Number(res.headers["content-length"])).toBe(res.rawPayload.length);
    const again = await get(thumbUrl(ifcVid), { "if-none-match": String(res.headers.etag) });
    expect(again.statusCode).toBe(304);
    // Not listed among the viewer previews.
    const preview = (await get(`/projects/${pid}/versions/${ifcVid}/preview`)).json();
    expect(preview.previews.map((x: { kind: string }) => x.kind)).not.toContain("thumb");
  });

  it("makes a drawing's picture after its 2D scene", async () => {
    dxfVid = await upload("Donatı.dxf", DXF);
    await jobs.drain();
    expect(await row(dxfVid)).toMatchObject({ status: "ready", meta: { fileThumb: { source: "drawing" } } });
    const res = await get(thumbUrl(dxfVid));
    expect(res.statusCode).toBe(200);
    expect(isWebp(res.rawPayload)).toBe(true);
  });

  it("makes it lazily for a version that has none (stored before thumbnails)", async () => {
    for (const vid of [ifcVid, dxfVid]) {
      const old = (await row(vid))!.storageKey!;
      await dropRow(vid);
      const res = await get(thumbUrl(vid));
      expect(res.statusCode, vid).toBe(202);
      // Asked again before it is done: no second job.
      await get(thumbUrl(vid));
      const queued = await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, FILE_THUMB_JOB), eq(jobsTable.status, "queued")));
      expect(queued.filter((j) => j.payload.versionId === vid)).toHaveLength(1);
      await jobs.drain();
      expect((await get(thumbUrl(vid))).statusCode).toBe(200);
      expect((await row(vid))!.storageKey).not.toBe(old);
    }
  });

  it("backfills current versions without one, in the background tier, models up to the limit", async () => {
    await dropRow(ifcVid);
    await dropRow(dxfVid);
    expect(await queueFileThumbnailBackfill(handle.db, jobs, { models: 0 })).toEqual({ drawings: 1, models: 0 });
    expect(await queueFileThumbnailBackfill(handle.db, jobs, { models: 5 })).toEqual({ drawings: 0, models: 1 });
    const queued = await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, FILE_THUMB_JOB), eq(jobsTable.status, "queued")));
    expect(queued.every((j) => j.payload.background === true)).toBe(true);
    await jobs.drain();
    expect((await row(ifcVid))!.status).toBe("ready");
    expect((await row(dxfVid))!.status).toBe("ready");
    // Done once: nothing more to queue.
    expect(await queueFileThumbnailBackfill(handle.db, jobs)).toEqual({ drawings: 0, models: 0 });
  });

  it("moves a backfilled picture up when someone asks for it", async () => {
    await dropRow(ifcVid);
    expect(await queueFileThumbnailBackfill(handle.db, jobs, { models: 5 })).toMatchObject({ models: 1 });
    const mine = async () =>
      (await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, FILE_THUMB_JOB), eq(jobsTable.status, "queued")))).filter((j) => j.payload.versionId === ifcVid);
    expect((await mine())[0]!.payload.background).toBe(true);
    expect((await get(thumbUrl(ifcVid))).statusCode).toBe(202);
    const after = await mine();
    expect(after).toHaveLength(1);
    expect(after[0]!.payload.background).toBeUndefined();
    await jobs.drain();
    expect((await row(ifcVid))!.status).toBe("ready");
  });

  it("waits for free memory instead of squeezing the server", async () => {
    await dropRow(ifcVid);
    await buildFileThumbnail({ db: handle.db, storage, jobs, freeMemoryMb: async () => 100 }, ifcVid);
    expect((await row(ifcVid))!.status).toBe("pending");
    const [deferred] = await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, FILE_THUMB_JOB), eq(jobsTable.status, "queued")));
    expect(deferred!.payload).toMatchObject({ versionId: ifcVid, deferrals: 1, background: true });
    expect(deferred!.runAfter!.getTime()).toBeGreaterThan(Date.now() + 60_000);
    // After the last try it gives up: the card keeps the file type.
    await buildFileThumbnail({ db: handle.db, storage, jobs, freeMemoryMb: async () => 100 }, ifcVid, 6);
    expect((await row(ifcVid))!.status).toBe("unavailable");
    expect((await get(thumbUrl(ifcVid))).statusCode).toBe(404);
    await handle.db.delete(jobsTable).where(eq(jobsTable.id, deferred!.id));
  });

  it("answers 404 for files without one and refuses those who cannot see the file", async () => {
    const pdf = await upload("Pafta.pdf", Buffer.from("%PDF-1.4\n%%EOF\n"));
    expect((await get(thumbUrl(pdf))).statusCode).toBe(404);
    const other = await login("other@ft.test");
    const res = await get(thumbUrl(dxfVid), {}, other);
    expect([403, 404]).toContain(res.statusCode);
  });
});
