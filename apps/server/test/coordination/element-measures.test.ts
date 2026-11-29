/** Volume measurement (#207 P3): element measures from the quantity index, with the viewer's folder permissions. */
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
import { LocalStorage } from "../../src/core/platform/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const IFC = readFileSync(path.join(here, "../fixtures/mep-quantities.ifc"));
const PIPE_A = "0MepPipeA000000000001";
const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-measures-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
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
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    upload: async (url: string, name: string, data: Buffer) => {
      const form = new FormData();
      form.append("file", new Blob([data]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({ method: "POST", url: `/api/v1${url}`, headers: { cookie, "content-type": req.headers.get("content-type")! }, payload: Buffer.from(await req.arrayBuffer()) });
      return { status: res.statusCode, body: res.json() };
    },
  };
}

describe("element measures", () => {
  let admin: ReturnType<typeof api>, viewer: ReturnType<typeof api>, blind: ReturnType<typeof api>;
  let pid = "", version = "";

  it("sets up a model", async () => {
    admin = api(await login("admin@7d.test"));
    const ids: Record<string, string> = {};
    for (const k of ["viewer", "blind"]) ids[k] = (await admin.post("/users", { email: `${k}@m.test`, name: k, password: PW })).body.id;
    const p = (await admin.post("/projects", { code: "MSR", name: "Ölçü" })).body;
    pid = p.id;
    const root = (await admin.get(`/projects/${pid}/folders/${p.rootFolderId}/contents`)).body.folders[0].id;
    const folder = (await admin.post(`/projects/${pid}/folders`, { parentId: root, name: "Modeller" })).body.id;
    for (const k of ["viewer", "blind"]) await admin.post(`/projects/${pid}/members`, { email: `${k}@m.test` });
    await admin.put(`/projects/${pid}/folders/${folder}/permissions`, { entries: [{ subjectType: "user", subjectId: ids.viewer, level: "view" }] });
    const up = await admin.upload(`/projects/${pid}/folders/${folder}/files`, "Mekanik.ifc", IFC);
    await jobs.drain();
    version = (await admin.get(`/projects/${pid}/files/${up.body.results[0].fileId}`)).body.latest.id;
    viewer = api(await login("viewer@m.test"));
    blind = api(await login("blind@m.test"));
  });

  it("measures an element (after the index is built) and leaves unknown ones empty", async () => {
    let r = await viewer.post(`/projects/${pid}/versions/${version}/measures`, { guids: [PIPE_A, "unknown00000000000000x"] });
    if (r.status === 409) {
      await jobs.drain();
      r = await viewer.post(`/projects/${pid}/versions/${version}/measures`, { guids: [PIPE_A, "unknown00000000000000x"] });
    }
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [pipe, unknown] = r.body.elements;
    expect(pipe.guid).toBe(PIPE_A);
    expect(pipe.length).toBeGreaterThan(0);
    expect(pipe.box).toHaveLength(3);
    expect(unknown).toEqual({ guid: "unknown00000000000000x", volume: null, area: null, length: null, box: null });
    expect(r.body.total.measured).toBe(1);
  });

  it("follows the model's folder permissions and validates the request", async () => {
    expect((await blind.post(`/projects/${pid}/versions/${version}/measures`, { guids: [PIPE_A] })).status).toBe(404);
    expect((await viewer.post(`/projects/${pid}/versions/${version}/measures`, { guids: [] })).status).toBe(400);
  });
});
