import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { testStorage } from "../helpers/test-storage.js";
import { noPreviewReason } from "../../src/files/model-formats.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => readFileSync(path.join(here, "../fixtures", n));
const PW = "Sifre-1234567";

let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-mset-"));
  handle = await openDb("memory://");
  const storage = await testStorage(dataDir);
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, list: { name: string; data: Buffer | string }[]) => {
      const form = new FormData();
      for (const f of list) form.append("file", new Blob([f.data]), f.name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}

describe("model sets bound to folders and the no-preview reason", () => {
  let admin: ReturnType<typeof api>;
  let semih: ReturnType<typeof api>; // can see folder A only
  let projectId: string;
  let folderA: string;
  let folderB: string;
  let subA: string;
  let setId: string;
  const fileIds: Record<string, string> = {};

  const upload = async (folder: string, name: string, data: Buffer | string) => {
    const up = await admin.upload(`/projects/${projectId}/folders/${folder}/files`, [{ name, data }]);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    return up.body.results[0].fileId as string;
  };
  const names = (body: any) => body.items.map((i: any) => i.fileName).sort();

  it("sets up a project with two model folders", async () => {
    admin = api(await login("admin@7d.test"));
    const u = await admin.post("/users", { email: "semih@7d.test", name: "Semih", password: PW });
    const p = await admin.post("/projects", { code: "MSF", name: "Set klasörleri" });
    projectId = p.body.id;
    const contents = await admin.get(`/projects/${projectId}/folders/${p.body.rootFolderId}/contents`);
    const parent = contents.body.folders[0].id;
    folderA = (await admin.post(`/projects/${projectId}/folders`, { parentId: parent, name: "Mimari" })).body.id;
    folderB = (await admin.post(`/projects/${projectId}/folders`, { parentId: parent, name: "Mekanik" })).body.id;
    subA = (await admin.post(`/projects/${projectId}/folders`, { parentId: folderA, name: "Alt" })).body.id;
    await admin.post(`/projects/${projectId}/members`, { email: "semih@7d.test" });
    expect((await admin.put(`/projects/${projectId}/folders/${folderA}/permissions`, { entries: [{ subjectType: "user", subjectId: u.body.id, level: "view" }] })).status).toBe(200);
    semih = api(await login("semih@7d.test"));
    fileIds.arch = await upload(folderA, "ARC.ifc", fixture("coord-arch.ifc"));
    fileIds.mep = await upload(folderB, "MEP.ifc", fixture("coord-mep.ifc"));
    await upload(folderA, "notes.txt", "hello");
    await jobs.drain();
  });

  it("adds models of a bound folder (and subfolders) automatically, latest version, never non-models", async () => {
    const res = await admin.post(`/projects/${projectId}/model-sets`, { name: "Klasör seti", items: [], folderIds: [folderA] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    setId = res.body.id;
    expect(res.body.folderIds).toEqual([folderA]);
    expect(names(res.body)).toEqual(["ARC.ifc"]);
    expect(res.body.items[0]).toMatchObject({ versionId: null, viaFolder: true, noPreview: null, resolvedVersion: 1 });
    // A new upload (also into a subfolder) shows up without touching the set.
    fileIds.sub = await upload(subA, "SUB.ifc", fixture("coord-mep.ifc"));
    await jobs.drain();
    expect(names((await admin.get(`/projects/${projectId}/model-sets/${setId}`)).body)).toEqual(["ARC.ifc", "SUB.ifc"]);
    // A new version is picked up as the latest.
    await admin.upload(`/projects/${projectId}/folders/${folderA}/files`, [{ name: "ARC.ifc", data: fixture("coord-arch.ifc") }]);
    await jobs.drain();
    const again = await admin.get(`/projects/${projectId}/model-sets/${setId}`);
    expect(again.body.items.find((i: any) => i.fileName === "ARC.ifc").resolvedVersion).toBe(2);
  });

  it("drops a file from the set when it leaves the folder or is deleted", async () => {
    expect((await admin.patch(`/projects/${projectId}/files/${fileIds.sub}`, { folderId: folderB })).status).toBe(200);
    expect(names((await admin.get(`/projects/${projectId}/model-sets/${setId}`)).body)).toEqual(["ARC.ifc"]);
    expect((await admin.patch(`/projects/${projectId}/files/${fileIds.sub}`, { folderId: subA })).status).toBe(200);
    expect(names((await admin.get(`/projects/${projectId}/model-sets/${setId}`)).body)).toEqual(["ARC.ifc", "SUB.ifc"]);
    expect((await admin.del(`/projects/${projectId}/files/${fileIds.sub}`)).status).toBe(200);
    expect(names((await admin.get(`/projects/${projectId}/model-sets/${setId}`)).body)).toEqual(["ARC.ifc"]);
  });

  it("resolves folder items per user: no access to a folder, no items", async () => {
    // Semih sees folder A, not B.
    expect((await admin.patch(`/projects/${projectId}/model-sets/${setId}`, { folderIds: [folderA, folderB] })).status).toBe(200);
    const asSemih = await semih.get(`/projects/${projectId}/model-sets/${setId}`);
    expect(names(asSemih.body)).toEqual(["ARC.ifc"]);
    expect(asSemih.body.items.some((i: any) => i.hidden)).toBe(false);
    expect(names((await admin.get(`/projects/${projectId}/model-sets/${setId}`)).body)).toEqual(["ARC.ifc", "MEP.ifc"]);
    // Folder choices only list folders the caller can see; a folder they cannot see cannot be bound.
    const list = await semih.get(`/projects/${projectId}/model-set-folders`);
    expect(list.body.map((f: any) => f.id)).toContain(folderA);
    expect(list.body.map((f: any) => f.id)).not.toContain(folderB);
    const bad = await semih.post(`/projects/${projectId}/model-sets`, { name: "X", items: [], folderIds: [folderB] });
    expect(bad.status).toBe(404);
    // Unknown folder id, empty set.
    expect((await admin.post(`/projects/${projectId}/model-sets`, { name: "Y", items: [], folderIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(404);
    expect((await admin.post(`/projects/${projectId}/model-sets`, { name: "Z", items: [], folderIds: [] })).status).toBe(400);
  });

  it("keeps explicit items and unbinding removes the folder's models", async () => {
    const res = await admin.patch(`/projects/${projectId}/model-sets/${setId}`, { items: [{ fileId: fileIds.mep, versionId: null }], folderIds: [folderA] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(names(res.body)).toEqual(["ARC.ifc", "MEP.ifc"]);
    expect(res.body.items.find((i: any) => i.fileName === "MEP.ifc").viaFolder).toBeUndefined();
    const un = await admin.patch(`/projects/${projectId}/model-sets/${setId}`, { folderIds: [] });
    expect(names(un.body)).toEqual(["MEP.ifc"]);
  });

  it("explains why a model has no preview", async () => {
    expect(noPreviewReason("a.ifc", "ready")).toBeNull();
    expect(noPreviewReason("a.ifc", "failed")).toBe("failed");
    expect(noPreviewReason("a.ifc", "pending")).toBe("pending");
    expect(noPreviewReason("a.ifc", null)).toBe("none");
    expect(noPreviewReason("a.xyz", "ready")).toBe("format");
    const models = await admin.get(`/projects/${projectId}/models`);
    expect(models.body.every((m: any) => m.noPreview === null || typeof m.noPreview === "string")).toBe(true);
    expect(models.body[0]).toHaveProperty("noPreview");
  });
});
