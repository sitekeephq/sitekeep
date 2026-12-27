/**
 * The 3D views of a converted model (Revit through Connect 0.15.0, rvt-rs `--views-json`): the converter writes the
 * list beside the IFC, the job stores it with the model and serves it to the viewer (GET …/versions/:vid/views). A
 * stand-in converter copies an IFC fixture and writes a small list, so the test needs no converter program.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { files, fileVersions, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { setModelFormats, type ModelFormat } from "../../src/files/model-formats.js";
import { purgeFiles } from "../../src/modules/documents/trash.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const WALL = path.join(here, "../fixtures/sample-wall.ifc");
const PW = "Sifre-1234567";

let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let storage: LocalStorage;
let dataDir: string;
let cookie: string;
let pid: string;
let folderId: string;

/** Views files the stand-in converter wrote (removed by the job once stored). */
const written: string[] = [];
let run = 0;
const viewsOf = (n: number) => ({
  schema: "rvt-rs/revit-views/1",
  default_view: "Coordination",
  default_source: "publish",
  views: [{ id: 1, name: "Coordination", default: true, published: true, hidden: [`guid-${n}`] }],
});

/** ".rvt" → the wall fixture; "gorunum" files also list their views, "disarida" ones name a file elsewhere. */
const fakeRevit: ModelFormat = {
  extensions: ["rvt"],
  label: "Revit",
  async toIfc(input, output) {
    const text = readFileSync(input, "utf8");
    copyFileSync(WALL, output);
    const base = { format: "rvt", tool: "test-converter 1.0", sourceVersion: "2024" };
    if (text.includes("disarida")) {
      const elsewhere = path.join(dataDir, "elsewhere.views.json");
      writeFileSync(elsewhere, JSON.stringify(viewsOf(0)));
      return { ...base, viewsFile: elsewhere };
    }
    if (!text.includes("gorunum")) return base;
    const file = `${output}.views.json`;
    writeFileSync(file, JSON.stringify(viewsOf(++run)));
    written.push(file);
    return { ...base, views: { defaultView: "Coordination", defaultSource: "publish", count: 1, published: 1 }, viewsFile: file };
  },
};

const call = (method: "GET" | "POST", url: string, headers: Record<string, string> = {}) =>
  app.inject({ method, url: `/api/v1${url}`, headers: { cookie, ...headers } });

async function upload(name: string, data: string) {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(data)]), name);
  const req = new Request("http://x", { method: "POST", body: form });
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${pid}/folders/${folderId}/files`,
    headers: { cookie, "content-type": req.headers.get("content-type")! },
    payload: Buffer.from(await req.arrayBuffer()),
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function latestOf(name: string) {
  const [row] = await handle.db
    .select({ v: fileVersions })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(eq(files.name, name))
    .orderBy(desc(fileVersions.version))
    .limit(1);
  return row!.v;
}

beforeAll(async () => {
  setModelFormats(() => [fakeRevit]);
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-revit-views-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs, secretKey: Buffer.alloc(32, 7) });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@7d.test", password: PW } });
  cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  const p = JSON.parse((await app.inject({ method: "POST", url: "/api/v1/projects", headers: { cookie }, payload: { code: "RVW", name: "Views" } })).body);
  pid = p.id;
  folderId = JSON.parse((await call("GET", `/projects/${pid}/folders/${p.rootFolderId}/contents`)).body).folders[0].id;
});

afterAll(async () => {
  setModelFormats(() => []);
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("Revit views of a converted model", () => {
  it("stores the converter's views file with the model and serves it to the viewer", async () => {
    await upload("RVW-MIM.rvt", "gorunum 1");
    await jobs.drain();
    const v = await latestOf("RVW-MIM.rvt");
    expect(v.derivativeStatus, v.derivativeError ?? "").toBe("ready");
    const source = v.ifcSummary!.source!;
    expect(source.views).toEqual({ defaultView: "Coordination", defaultSource: "publish", count: 1, published: 1 });
    expect(source.viewsKey).toBeTruthy();
    // The temporary path is not kept in the summary, and the temporary file is gone.
    expect(source).not.toHaveProperty("viewsFile");
    expect(existsSync(written.at(-1)!)).toBe(false);
    const res = await call("GET", `/projects/${pid}/versions/${v.id}/views`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.body)).toEqual(viewsOf(1));
    // Unchanged: a cheap 304.
    const again = await call("GET", `/projects/${pid}/versions/${v.id}/views`, { "if-none-match": String(res.headers.etag) });
    expect(again.statusCode).toBe(304);
  });

  it("keeps the list when the viewer model is rebuilt from the kept IFC", async () => {
    const before = await latestOf("RVW-MIM.rvt");
    await jobs.enqueue("ifc_to_frag", { versionId: before.id, upgrade: true });
    await jobs.drain();
    const after = await latestOf("RVW-MIM.rvt");
    expect(after.ifcSummary?.source?.viewsKey).toBe(before.ifcSummary?.source?.viewsKey);
    expect(JSON.parse((await call("GET", `/projects/${pid}/versions/${after.id}/views`)).body)).toEqual(viewsOf(1));
  });

  it("replaces the list when the model is converted again and removes the old file", async () => {
    const before = await latestOf("RVW-MIM.rvt");
    const oldKey = before.ifcSummary!.source!.viewsKey!;
    expect((await call("POST", `/projects/${pid}/versions/${before.id}/convert-again`)).statusCode).toBe(200);
    await jobs.drain();
    const after = await latestOf("RVW-MIM.rvt");
    expect(after.ifcSummary?.source?.viewsKey).toBeTruthy();
    expect(after.ifcSummary?.source?.viewsKey).not.toBe(oldKey);
    expect(await storage.exists(oldKey)).toBe(false);
    expect(JSON.parse((await call("GET", `/projects/${pid}/versions/${after.id}/views`)).body)).toEqual(viewsOf(2));
  });

  it("answers 404 for models without a list, and takes no file from outside the converter's folder", async () => {
    await upload("RVW-ESKI.rvt", "revit bytes");
    await upload("RVW-DIS.rvt", "disarida");
    await jobs.drain();
    for (const name of ["RVW-ESKI.rvt", "RVW-DIS.rvt"]) {
      const v = await latestOf(name);
      expect(v.derivativeStatus, v.derivativeError ?? "").toBe("ready");
      expect(v.ifcSummary?.source?.viewsKey).toBeUndefined();
      expect((await call("GET", `/projects/${pid}/versions/${v.id}/views`)).statusCode).toBe(404);
    }
    expect(existsSync(path.join(dataDir, "elsewhere.views.json"))).toBe(true);
  });

  it("removes the list with the file when it is purged", async () => {
    const v = await latestOf("RVW-MIM.rvt");
    const key = v.ifcSummary!.source!.viewsKey!;
    await purgeFiles(handle.db, storage, [v.fileId]);
    expect(await storage.exists(key)).toBe(false);
  });
});
