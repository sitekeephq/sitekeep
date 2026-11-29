/**
 * Proje Ayarları → Modüller → Menü ve İzinler (#207 P2): the module x permission level matrix is enforced on
 * the API — `none` answers 403 to reads and writes, `view` to writes only, a member with several roles gets
 * the most permissive level, project administrators are never restricted, only they change the settings,
 * and the caller's project DTO says what is hidden or read-only.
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

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-menu-"));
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

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
  };
}
type Api = ReturnType<typeof api>;

describe("menu access matrix", () => {
  let admin: Api;
  let pa: Api; // project administrator
  let viewer: Api; // role "Gözlemci": issues view only
  let both: Api; // "Gözlemci" + "Saha": the more permissive wins
  let other: Api; // no role
  let pid = "";
  let other2 = ""; // another project
  const role: Record<string, string> = {};

  it("sets up a project with roles", async () => {
    admin = api(await login("admin@7d.test"));
    const company = (await admin.post("/companies", { name: "Alfa" })).body.id;
    for (const email of ["pa@a.test", "viewer@a.test", "both@a.test", "other@a.test"])
      expect((await admin.post("/users", { email, name: email.split("@")[0], password: PW, companyId: company })).status).toBe(200);
    pid = (await admin.post("/projects", { code: "MNU", name: "Menu" })).body.id;
    other2 = (await admin.post("/projects", { code: "MNU2", name: "Menu 2" })).body.id;
    await admin.post(`/projects/${pid}/companies`, { companyId: company });
    expect((await admin.post(`/projects/${pid}/members`, { email: "pa@a.test", isProjectAdmin: true })).status).toBe(200);
    for (const email of ["viewer@a.test", "both@a.test", "other@a.test"]) expect((await admin.post(`/projects/${pid}/members`, { email })).status).toBe(200);
    for (const name of ["Gözlemci", "Saha"]) {
      const r = await admin.post(`/projects/${pid}/roles`, { name, companyId: company });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      role[name] = r.body.id;
    }
    const ids = Object.fromEntries(((await admin.get(`/projects/${pid}/members`)).body as { userId: string; email: string }[]).map((m) => [m.email, m.userId]));
    expect((await admin.post(`/projects/${pid}/roles/${role["Gözlemci"]}/members/${ids["viewer@a.test"]}`)).status).toBe(200);
    expect((await admin.post(`/projects/${pid}/roles/${role["Gözlemci"]}/members/${ids["both@a.test"]}`)).status).toBe(200);
    expect((await admin.post(`/projects/${pid}/roles/${role["Saha"]}/members/${ids["both@a.test"]}`)).status).toBe(200);
    pa = api(await login("pa@a.test"));
    viewer = api(await login("viewer@a.test"));
    both = api(await login("both@a.test"));
    other = api(await login("other@a.test"));
  });

  it("only project administrators read and change the settings; unknown roles and always-on entries are refused", async () => {
    expect((await viewer.get(`/projects/${pid}/menu-access`)).status).toBe(403);
    expect((await viewer.put(`/projects/${pid}/menu-access`, { hidden: ["reports"] })).status).toBe(403);
    expect((await pa.put(`/projects/${pid}/menu-access`, { hidden: ["files"] })).status).toBe(400);
    expect((await pa.put(`/projects/${pid}/menu-access`, { access: { issues: { [role["Gözlemci"]!]: "view", "not-a-role": "none" } } })).status).toBe(400);
    // A role of another project is not accepted either.
    const foreign = (await admin.post(`/projects/${other2}/roles`, { name: "Yabancı", companyId: (await admin.get("/companies")).body[0].id })).body.id;
    expect((await pa.put(`/projects/${pid}/menu-access`, { access: { issues: { [foreign]: "none" } } })).status).toBe(400);
    const r = await pa.put(`/projects/${pid}/menu-access`, {
      hidden: ["reports"],
      access: { issues: { [role["Gözlemci"]!]: "view", "*": "none" }, works: { [role["Gözlemci"]!]: "none" } },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.hidden).toEqual(["reports"]);
    expect((await pa.get(`/projects/${pid}/menu-access`)).body.access.issues["*"]).toBe("none");
  });

  it("enforces the levels on the API", async () => {
    const issue = { title: "Test", priority: "normal" };
    // Gözlemci: issues read-only, works hidden.
    expect((await viewer.get(`/projects/${pid}/issues`)).status).toBe(200);
    const w = await viewer.post(`/projects/${pid}/issues`, issue);
    expect(w.status).toBe(403);
    expect(w.body.code ?? w.body.error).toMatch(/menu_read_only/);
    expect((await viewer.get(`/projects/${pid}/works`)).status).toBe(403);
    // Other members (no role): issues hidden.
    expect((await other.get(`/projects/${pid}/issues`)).status).toBe(403);
    // Both roles: Saha has no rule for issues -> "*"... the more permissive of Gözlemci (view) and Saha (others: none) = view.
    expect((await both.get(`/projects/${pid}/issues`)).status).toBe(200);
    expect((await both.post(`/projects/${pid}/issues`, issue)).status).toBe(403);
    // Works: Gözlemci none, Saha unrestricted -> edit wins.
    expect((await both.get(`/projects/${pid}/works`)).status).toBe(200);
    // Hidden entry: refused for members, open to project administrators.
    expect((await viewer.get(`/projects/${pid}/reports/catalog`)).status).toBe(403);
    expect((await pa.get(`/projects/${pid}/reports/catalog`)).status).toBe(200);
    expect((await pa.post(`/projects/${pid}/issues`, issue)).status).toBe(200);
    // Documents are never restricted.
    expect((await other.get(`/projects/${pid}`)).status).toBe(200);
  });

  it("the project DTO tells each caller what is hidden or read-only", async () => {
    const v = (await viewer.get(`/projects/${pid}`)).body;
    expect(v.menu.hidden).toEqual(["reports", "works"]);
    expect(v.menu.readOnly).toEqual(["issues"]);
    const o = (await other.get(`/projects/${pid}`)).body;
    expect(o.menu.hidden).toEqual(["issues", "reports"]);
    const a = (await pa.get(`/projects/${pid}`)).body;
    expect(a.menu.hidden).toEqual(["reports"]);
    expect(a.menu.readOnly).toEqual([]);
  });

  it("another project is untouched and outsiders still get 404", async () => {
    expect((await admin.post(`/projects/${other2}/members`, { email: "viewer@a.test" })).status).toBe(200);
    expect((await viewer.get(`/projects/${other2}/works`)).status).toBe(200);
    expect((await viewer.get(`/projects/${other2}/menu-access`)).status).toBe(403);
    const outsider = (await admin.post("/projects", { code: "MNU3", name: "Menu 3" })).body.id;
    expect((await viewer.get(`/projects/${outsider}/issues`)).status).toBe(404);
  });
});
