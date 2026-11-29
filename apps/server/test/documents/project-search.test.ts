/**
 * Project search (Ctrl+K, #207): files, issues and works in one box, and the permission scoping:
 * a file in a folder the caller cannot read is never returned, and the works found are exactly
 * ones the works list shows the caller.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { hasManage } from "../helpers/modules.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sk-psearch-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  const passwordHash = await hashPassword(PW);
  await handle.db.insert(users).values([
    { email: "admin@ps.test", name: "Admin", passwordHash, isAdmin: true },
    { email: "murat@ps.test", name: "Murat", passwordHash },
  ]);
});
afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dir, { recursive: true, force: true });
});

async function client(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: r.statusCode, body: r.body ? r.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p: unknown = {}) => call("POST", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    upload: async (url: string, name: string) => {
      const form = new FormData();
      form.append("file", new Blob([name]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const r = await app.inject({ method: "POST", url: `/api/v1${url}`, headers: { cookie, "content-type": req.headers.get("content-type")! }, payload: Buffer.from(await req.arrayBuffer()) });
      return r.json();
    },
  };
}

describe("project search", () => {
  let admin: Awaited<ReturnType<typeof client>>;
  let murat: Awaited<ReturnType<typeof client>>;
  let pid = "";
  let issueNo = 0;
  const q = (who: typeof admin, term: string) => who.get(`/projects/${pid}/search/all?q=${encodeURIComponent(term)}`);

  beforeAll(async () => {
    admin = await client("admin@ps.test");
    murat = await client("murat@ps.test");
    const p = await admin.post("/projects", { code: "PSR", name: "Arama" });
    pid = p.body.id;
    expect((await admin.post(`/projects/${pid}/members`, { email: "murat@ps.test" })).status).toBe(200);
    const root = (await admin.get(`/projects/${pid}/folders/${p.body.rootFolderId}/contents`)).body;
    const wip = root.folders.find((f: { state: string }) => f.state === "wip").id;
    const shared = root.folders.find((f: { state: string }) => f.state === "shared").id;
    const secret = (await admin.post(`/projects/${pid}/folders`, { parentId: wip, name: "Gizli" })).body.id;
    const open = (await admin.post(`/projects/${pid}/folders`, { parentId: shared, name: "Açık" })).body.id;
    const muratId = (await admin.get(`/projects/${pid}/members`)).body.find((m: { email: string }) => m.email === "murat@ps.test").userId;
    await admin.put(`/projects/${pid}/folders/${open}/permissions`, { entries: [{ subjectType: "user", subjectId: muratId, level: "view" }] });
    await admin.upload(`/projects/${pid}/folders/${secret}/files`, "Zemin gizli rapor.pdf");
    await admin.upload(`/projects/${pid}/folders/${open}/files`, "Zemin açık rapor.pdf");
    const issue = await admin.post(`/projects/${pid}/issues`, { title: "Zemin kotu uyumsuz" });
    expect(issue.status, JSON.stringify(issue.body)).toBe(200);
    issueNo = issue.body.number;
  });

  it("finds files and issues by title and issues by number, for a member", async () => {
    const r = (await q(murat, "zemin")).body;
    expect(r.files.map((f: { name: string }) => f.name)).toEqual(["Zemin açık rapor.pdf"]);
    expect(r.issues.map((i: { title: string }) => i.title)).toEqual(["Zemin kotu uyumsuz"]);
    const byNumber = (await q(murat, `#${issueNo}`)).body;
    expect(byNumber.issues.map((i: { number: number }) => i.number)).toEqual([issueNo]);
  });

  it("never returns a file from a folder the caller cannot read", async () => {
    const asAdmin = (await q(admin, "zemin")).body;
    expect(asAdmin.files.map((f: { name: string }) => f.name).sort()).toEqual(["Zemin açık rapor.pdf", "Zemin gizli rapor.pdf"]);
    const asMember = (await q(murat, "gizli")).body;
    expect(asMember.files).toEqual([]);
  });

  it("returns nothing for a short query and refuses a non-member", async () => {
    expect((await q(murat, "z")).body).toMatchObject({ files: [], issues: [], works: [], elements: [] });
    await admin.post("/users", { email: "out@ps.test", name: "Out", password: PW });
    const out = await client("out@ps.test");
    expect((await q(out, "zemin")).status).toBe(404);
  });

  it.skipIf(!hasManage)("finds only works the works list shows the caller", async () => {
    await admin.post(`/projects/${pid}/works`, { typeKey: "aksiyon", title: "Zemin aksiyonu" });
    for (const who of [admin, murat]) {
      const listed = ((await who.get(`/projects/${pid}/works`)).body as { id: string }[]).map((w) => w.id);
      const found = ((await q(who, "zemin")).body.works as { id: string }[]).map((w) => w.id);
      for (const id of found) expect(listed).toContain(id);
    }
    expect((await q(admin, "zemin")).body.works).toHaveLength(1);
  });
});
