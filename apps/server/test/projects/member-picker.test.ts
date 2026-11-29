/**
 * Member picker scope (#206 §0): a project administrator of customer A must not be able to list the
 * people of customer B — not through the Add Member picker (member-candidates, with any search or
 * limit), the user directory, the company list, API tokens or the MCP tools. Others are added by the
 * exact e-mail address only. System administrators see everyone; the admin-set scope widens it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { hasAi } from "../helpers/modules.js";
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-picker-"));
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
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
  };
}
type Api = ReturnType<typeof api>;

const emails = (rows: { email: string }[]) => rows.map((r) => r.email).sort();
const B_PEOPLE = ["bob@b.test", "bea@b.test", "ben@b.test"];
const leaksB = (text: string) => B_PEOPLE.some((e) => text.includes(e)) || /Beta|Bob|Bea|Ben|Gama|Gus|g\.test/.test(text);

describe("Add Member picker is scoped", () => {
  let admin: Api;
  let alice: Api; // project administrator of P1 (company A)
  let carol: Api; // plain member of P1
  const co: Record<string, string> = {};
  const p: Record<string, string> = {};

  it("sets up two customers on one server", async () => {
    admin = api({ cookie: await login("admin@7d.test") });
    for (const name of ["Alfa Yapı", "Beta İnşaat", "Gama Mühendislik"]) co[name] = (await admin.post("/companies", { name })).body.id;
    for (const [email, name, company] of [
      ["alice@a.test", "Alice", "Alfa Yapı"],
      ["anne@a.test", "Anne", "Alfa Yapı"], // same company, on no project
      ["carol@a.test", "Carol", "Alfa Yapı"],
      ["bob@b.test", "Bob", "Beta İnşaat"],
      ["bea@b.test", "Bea", "Beta İnşaat"],
      ["ben@b.test", "Ben", "Beta İnşaat"],
      ["gus@g.test", "Gus", "Gama Mühendislik"], // only on P2, never shares a project with Alice
    ] as const)
      expect((await admin.post("/users", { email, name, password: PW, companyId: co[company] })).status).toBe(200);
    for (const code of ["P1", "P2", "P3"]) p[code] = (await admin.post("/projects", { code, name: code })).body.id;
    const add = async (pid: string, email: string, isProjectAdmin = false) =>
      expect((await admin.post(`/projects/${pid}/members`, { email, isProjectAdmin })).status).toBe(200);
    await add(p.P1!, "alice@a.test", true);
    await add(p.P1!, "carol@a.test");
    await add(p.P2!, "bob@b.test", true);
    await add(p.P2!, "bea@b.test");
    await add(p.P2!, "gus@g.test");
    // P3: Alice administers it together with Bob (B's people reachable only with scope "projects").
    await add(p.P3!, "alice@a.test", true);
    await add(p.P3!, "bob@b.test");
    alice = api({ cookie: await login("alice@a.test") });
    carol = api({ cookie: await login("carol@a.test") });
  });

  it("default scope: the administrator's own company only, whatever the search or limit", async () => {
    const r = await alice.get(`/projects/${p.P1}/member-candidates`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.scope).toBe("company");
    // Alice and Carol are members already; Anne is the only one left in company A.
    expect(emails(r.body.candidates)).toEqual(["anne@a.test"]);
    for (const q of ["b", "b.test", "Beta", "bob", "%", "_", "@", "e"]) {
      const s = await alice.get(`/projects/${p.P1}/member-candidates?q=${encodeURIComponent(q)}`);
      expect(s.status).toBe(200);
      expect(leaksB(JSON.stringify(s.body)), q).toBe(false);
    }
    for (const limit of ["1", "200"]) expect(leaksB(JSON.stringify((await alice.get(`/projects/${p.P1}/member-candidates?limit=${limit}`)).body))).toBe(false);
    expect((await alice.get(`/projects/${p.P1}/member-candidates?limit=100000`)).status).toBe(400);
    // Paging: one at a time says there is more only when company A has more.
    const one = await alice.get(`/projects/${p.P3}/member-candidates?limit=1`);
    expect(one.body.candidates).toHaveLength(1);
    expect(one.body.truncated).toBe(true); // Anne and Carol
    expect(leaksB(JSON.stringify(one.body))).toBe(false);
  });

  it("only project administrators of that project get candidates", async () => {
    expect((await carol.get(`/projects/${p.P1}/member-candidates`)).status).toBe(403);
    expect([403, 404]).toContain((await alice.get(`/projects/${p.P2}/member-candidates`)).status);
  });

  it("the directory and company list do not show customer B either", async () => {
    const dir = await alice.get("/users");
    // P3 makes Bob a co-member; Bea and Ben (P2 / no project) stay hidden.
    expect(emails(dir.body)).not.toContain("bea@b.test");
    expect(emails(dir.body)).not.toContain("ben@b.test");
    expect(JSON.stringify(dir.body)).not.toContain("g.test");
    expect(JSON.stringify((await alice.get("/companies")).body)).not.toContain("Gama");
    expect(JSON.stringify((await carol.get("/users")).body)).not.toMatch(/b\.test/);
    expect(JSON.stringify((await carol.get("/companies")).body)).not.toContain("Beta");
  });

  it("anyone else only by the exact e-mail: added or 'no such user', nothing to browse", async () => {
    expect((await alice.post(`/projects/${p.P1}/members`, { email: "nobody@b.test" })).status).toBe(404);
    const added = await alice.post(`/projects/${p.P1}/members`, { email: "ben@b.test" });
    expect(added.status).toBe(200);
    expect(Object.keys(added.body).sort()).toEqual(["ok", "roleId", "userId"]);
  });

  it("API tokens and the MCP tools get the same answers", async () => {
    const token = (await alice.post("/auth/tokens", { name: "picker", scope: "read" })).body.token as string;
    const viaToken = api({ token });
    const c = await viaToken.get(`/projects/${p.P1}/member-candidates?q=b`);
    expect(c.status).toBe(200);
    expect(leaksB(JSON.stringify(c.body))).toBe(false);
    expect(emails((await viaToken.get("/users")).body)).not.toContain("bea@b.test");
    expect(JSON.stringify((await viaToken.get("/companies")).body)).not.toContain("Gama");
    if (!hasAi) return;
    let id = 0;
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        payload: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
      });
      return res.body;
    };
    // Beta is on Alice's projects by now (Bob on P3, Ben added above); Gama never is.
    expect(await tool("cde_companies_list", {})).not.toContain("Gama");
    expect(await tool("cde_members_list", { projectId: p.P1 })).not.toContain("gus@g.test");
    expect(await tool("cde_members_list", { projectId: p.P2 })).not.toContain("gus@g.test");
  });

  it("the system administrator widens the scope; system administrators always see everyone", async () => {
    expect((await alice.put("/admin/invitations", { memberPickerScope: "everyone" })).status).toBe(403);
    const set = await admin.put("/admin/invitations", { memberPickerScope: "projects" });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toEqual({ projectAdminsMayInvite: false, memberPickerScope: "projects" });
    // Projects Alice administers (P3): Bob comes in; Bea (P2 only) does not.
    const r = await alice.get(`/projects/${p.P1}/member-candidates`);
    expect(r.body.scope).toBe("projects");
    expect(emails(r.body.candidates)).toEqual(["anne@a.test", "bob@b.test"]);
    await admin.put("/admin/invitations", { memberPickerScope: "everyone" });
    expect(emails((await alice.get(`/projects/${p.P1}/member-candidates`)).body.candidates)).toEqual(["anne@a.test", "bea@b.test", "bob@b.test", "gus@g.test"]);
    await admin.put("/admin/invitations", { memberPickerScope: "company" });
    const all = await admin.get(`/projects/${p.P1}/member-candidates`);
    expect(all.body.scope).toBe("everyone");
    expect(emails(all.body.candidates)).toEqual(["anne@a.test", "bea@b.test", "bob@b.test", "gus@g.test"]);
    // The invite switch is kept when only the scope changes.
    await admin.put("/admin/invitations", { projectAdminsMayInvite: true });
    expect((await admin.get("/admin/invitations")).body).toEqual({ projectAdminsMayInvite: true, memberPickerScope: "company" });
  });
});
