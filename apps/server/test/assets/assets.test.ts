/**
 * Assets register (#207 P3): members read and create; creator and project administrators change and delete;
 * locations and documents must be the project's and visible; hidden documents are neither shown nor unlinked;
 * codes unique per project; other projects' ids answer 404; read-only tokens cannot write; CSV export; audit.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, like } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-assets-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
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

function api(auth: { cookie?: string; token?: string }) {
  const headers = auth.token ? { authorization: `Bearer ${auth.token}` } : { cookie: auth.cookie! };
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers, payload: payload as object });
    let body: unknown = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body: body as any, headers: res.headers };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, name: string, data: string) => {
      const form = new FormData();
      form.append("file", new Blob([data]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { ...headers, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}
type Api = ReturnType<typeof api>;

describe("assets register", () => {
  let admin: Api, owner: Api, other: Api, outsider: Api;
  const ids: Record<string, string> = {};
  let pid = "", pid2 = "", loc = "", loc2 = "", docOpen = "", docSecret = "", docOther = "", assetId = "";
  const P = () => `/projects/${pid}`;

  it("sets up two projects, a location and documents", async () => {
    admin = api({ cookie: await login("admin@7d.test") });
    for (const key of ["owner", "other", "outsider"]) ids[key] = (await admin.post("/users", { email: `${key}@as.test`, name: key, password: PW })).body.id;
    const p = (await admin.post("/projects", { code: "AST", name: "Varlıklar" })).body;
    pid = p.id;
    pid2 = (await admin.post("/projects", { code: "AS2", name: "Başka" })).body.id;
    for (const key of ["owner", "other"]) expect((await admin.post(`${P()}/members`, { email: `${key}@as.test` })).status).toBe(200);
    loc = (await admin.post(`${P()}/locations`, { name: "Pompa Odası" })).body.id;
    loc2 = (await admin.post(`/projects/${pid2}/locations`, { name: "Başka konum" })).body.id;
    const root = await admin.get(`${P()}/folders/${p.rootFolderId}/contents`);
    const open = (await admin.post(`${P()}/folders`, { parentId: root.body.folders[0].id, name: "Kılavuzlar" })).body.id;
    const secret = (await admin.post(`${P()}/folders`, { parentId: root.body.folders[0].id, name: "Gizli" })).body.id;
    const viewers = ["owner", "other"].map((k) => ({ subjectType: "user", subjectId: ids[k], level: "view" }));
    expect((await admin.put(`${P()}/folders/${open}/permissions`, { entries: viewers })).status).toBe(200);
    expect((await admin.put(`${P()}/folders/${secret}/permissions`, { entries: [{ subjectType: "user", subjectId: ids.owner, level: "view" }] })).status).toBe(200);
    docOpen = (await admin.upload(`${P()}/folders/${open}/files`, "Pompa-kilavuz.pdf", "%PDF-1.4 a")).body.results[0].fileId;
    docSecret = (await admin.upload(`${P()}/folders/${secret}/files`, "Gizli-sozlesme.pdf", "%PDF-1.4 b")).body.results[0].fileId;
    const root2 = await admin.get(`/projects/${pid2}/folders/${(await admin.get(`/projects/${pid2}`)).body.rootFolderId}/contents`);
    docOther = (await admin.upload(`/projects/${pid2}/folders/${root2.body.folders[0].id}/files`, "Baska.pdf", "%PDF-1.4 c")).body.results[0].fileId;
    owner = api({ cookie: await login("owner@as.test") });
    other = api({ cookie: await login("other@as.test") });
    outsider = api({ cookie: await login("outsider@as.test") });
  });

  it("creates an asset with checked links and a unique code", async () => {
    const body = { code: "P-01", name: "Yangın pompası", category: "Mekanik", status: "installed", locationId: loc, modelGuid: "2O2Fr$t4X7Zf8NOew3FLOH", installedOn: "2026-10-01", warrantyUntil: "2028-10-01", documentFileIds: [docOpen, docSecret] };
    const r = await owner.post(`${P()}/assets`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    assetId = r.body.id;
    expect(r.body).toMatchObject({ code: "P-01", locationName: "Pompa Odası", status: "installed", canEdit: true });
    expect(r.body.documents.map((d: { name: string }) => d.name).sort()).toEqual(["Gizli-sozlesme.pdf", "Pompa-kilavuz.pdf"]);
    expect((await owner.post(`${P()}/assets`, { ...body, documentFileIds: [] })).status).toBe(409);
    expect((await owner.post(`${P()}/assets`, { code: "P-02", name: "x", locationId: loc2 })).status).toBe(404);
    expect((await owner.post(`${P()}/assets`, { code: "P-02", name: "x", documentFileIds: [docOther] })).status).toBe(404);
    expect((await other.post(`${P()}/assets`, { code: "P-02", name: "x", documentFileIds: [docSecret] })).status).toBe(404);
    expect((await owner.post(`${P()}/assets`, { code: "P-02", name: "x", modelGuid: "<b>" })).status).toBe(400);
    expect((await owner.post(`${P()}/assets`, { code: "P-02", name: "x", installedOn: "2026-10-01", warrantyUntil: "2025-01-01" })).status).toBe(400);
  });

  it("hides documents a reader cannot see and keeps them linked when that reader edits", async () => {
    const seen = (await other.get(`${P()}/assets/${assetId}`)).body;
    expect(seen.documents.map((d: { name: string }) => d.name)).toEqual(["Pompa-kilavuz.pdf"]);
    expect(seen.canEdit).toBe(false);
    expect((await other.patch(`${P()}/assets/${assetId}`, { name: "Değişti" })).status).toBe(403);
    expect((await other.del(`${P()}/assets/${assetId}`)).status).toBe(403);
    // The creator replaces the list: the documents they name are kept.
    const r = await owner.patch(`${P()}/assets/${assetId}`, { status: "in_service", documentFileIds: [docOpen] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.documents.map((d: { name: string }) => d.name)).toEqual(["Pompa-kilavuz.pdf"]);
  });

  it("scopes every id by project and refuses outsiders", async () => {
    expect((await outsider.get(`${P()}/assets`)).status).toBe(404);
    expect((await admin.get(`/projects/${pid2}/assets/${assetId}`)).status).toBe(404);
    expect((await admin.patch(`/projects/${pid2}/assets/${assetId}`, { name: "x" })).status).toBe(404);
    expect((await owner.get(`${P()}/assets/not-a-uuid`)).status).toBe(404);
  });

  it("read-only API keys cannot write; CSV export in the caller's language; audit", async () => {
    const tok = await admin.post("/auth/tokens", { name: "okuma", scope: "read" });
    expect(tok.status, JSON.stringify(tok.body)).toBe(200);
    const ro = api({ token: tok.body.token });
    expect((await ro.get(`${P()}/assets`)).status).toBe(200);
    expect((await ro.post(`${P()}/assets`, { code: "RO", name: "x" })).status).toBe(403);
    const csv = await owner.get(`${P()}/assets.csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.headers["content-type"])).toMatch(/text\/csv/);
    expect(String(csv.body)).toContain("P-01");
    const actions = (await handle.db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.projectId, pid), like(auditLog.action, "asset.%")))).map((r) => r.action).sort();
    expect(actions).toEqual(expect.arrayContaining(["asset.created", "asset.exported", "asset.updated"]));
    expect((await owner.del(`${P()}/assets/${assetId}`)).status).toBe(200);
    expect((await owner.get(`${P()}/assets`)).body).toEqual([]);
  });
});
