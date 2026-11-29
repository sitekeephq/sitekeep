/**
 * Data Connector (#207 P3): the OData feed is off by default (404), turned on in the Privacy Centre, takes an API
 * key as Bearer or as the Basic password (never a session cookie as Basic), reads only what the key's user may
 * see (member projects, the key's project limit, folder permissions), supports $filter/$select/$top/$skip with
 * nextLink, and audits every read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-odata-"));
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

async function call(method: string, url: string, headers: Record<string, string>, payload?: unknown) {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers, payload: payload as object });
  let body: any = res.body;
  try {
    body = res.json();
  } catch {
    /* XML or empty */
  }
  return { status: res.statusCode, body, headers: res.headers };
}

const basic = (key: string) => ({ authorization: `Basic ${Buffer.from(`powerbi:${key}`).toString("base64")}` });
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

describe("OData data connector", () => {
  let adminCookie = "", userCookie = "", key = "", limitedKey = "";
  let p1 = "", p2 = "", p3 = "";
  const admin = (m: string, u: string, p?: unknown) => call(m, u, { cookie: adminCookie }, p);
  const asUser = (m: string, u: string, p?: unknown) => call(m, u, { cookie: userCookie }, p);

  it("sets up projects, folders, files and issues", async () => {
    adminCookie = await login("admin@7d.test");
    const uid = (await admin("POST", "/users", { email: "bi@od.test", name: "BI", password: PW })).body.id;
    const mk = async (code: string) => (await admin("POST", "/projects", { code, name: code })).body;
    const a = await mk("OD1");
    const b = await mk("OD2");
    p1 = a.id;
    p2 = b.id;
    p3 = (await mk("OD3")).id; // not a member
    await admin("POST", `/projects/${p1}/members`, { email: "bi@od.test", isProjectAdmin: true });
    await admin("POST", `/projects/${p2}/members`, { email: "bi@od.test" });
    const root = (await admin("GET", `/projects/${p2}/folders/${b.rootFolderId}/contents`)).body.folders[0].id;
    const open = (await admin("POST", `/projects/${p2}/folders`, { parentId: root, name: "Açık" })).body.id;
    const secret = (await admin("POST", `/projects/${p2}/folders`, { parentId: root, name: "Gizli" })).body.id;
    await admin("PUT", `/projects/${p2}/folders/${open}/permissions`, { entries: [{ subjectType: "user", subjectId: uid, level: "view" }] });
    await admin("PUT", `/projects/${p2}/folders/${secret}/permissions`, { entries: [] });
    const upload = async (pid: string, folder: string, name: string) => {
      const form = new FormData();
      form.append("file", new Blob(["%PDF-1.4"]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({ method: "POST", url: `/api/v1/projects/${pid}/folders/${folder}/files`, headers: { cookie: adminCookie, "content-type": req.headers.get("content-type")! }, payload: Buffer.from(await req.arrayBuffer()) });
      expect(res.statusCode, res.body).toBe(200);
    };
    await upload(p2, open, "Acik-plan.pdf");
    await upload(p2, secret, "Gizli-plan.pdf");
    for (const pid of [p1, p2, p3]) for (const title of ["Birinci", "İkinci", "Üçüncü"]) await admin("POST", `/projects/${pid}/issues`, { title, priority: "normal" });
    userCookie = await login("bi@od.test");
    key = (await asUser("POST", "/auth/tokens", { name: "Power BI", scope: "read" })).body.token;
    limitedKey = (await asUser("POST", "/auth/tokens", { name: "Tek proje", scope: "read", projectIds: [p1] })).body.token;
    expect(key).toMatch(/^sitekeep_/);
  });

  it("is off by default: every feed URL answers 404", async () => {
    for (const u of ["/odata", "/odata/$metadata", "/odata/Projects"]) expect((await call("GET", u, bearer(key))).status).toBe(404);
  });

  it("only a system administrator turns it on, in the Privacy Centre", async () => {
    expect((await asUser("PUT", "/admin/privacy/connections/odata", { enabled: true })).status).toBe(403);
    const r = await admin("PUT", "/admin/privacy/connections/odata", { enabled: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.find((c: { id: string }) => c.id === "odata")).toMatchObject({ enabled: true, location: "inbound", toggleable: true });
  });

  it("asks for credentials and accepts the key as Bearer or Basic, not a session as Basic", async () => {
    const none = await call("GET", "/odata/Projects", {});
    expect(none.status).toBe(401);
    expect(String(none.headers["www-authenticate"])).toMatch(/^Basic/);
    expect((await call("GET", "/odata/Projects", basic("wrong"))).status).toBe(401);
    const sessionToken = userCookie.split("=")[1]!;
    expect((await call("GET", "/odata/Projects", basic(sessionToken))).status).toBe(401);
    const svc = await call("GET", "/odata", basic(key));
    expect(svc.status).toBe(200);
    expect(svc.headers["odata-version"]).toBe("4.0");
    expect(svc.body.value.map((s: { name: string }) => s.name)).toEqual(["Projects", "Documents", "Issues"]);
    const meta = await call("GET", "/odata/$metadata", bearer(key));
    expect(meta.status).toBe(200);
    expect(String(meta.body)).toContain('<EntitySet Name="Documents" EntityType="SiteKeep.Document"/>');
  });

  it("reads only member projects, visible folders and within the key's project limit", async () => {
    const projects = (await call("GET", "/odata/Projects", basic(key))).body.value.map((p: { Code: string }) => p.Code);
    expect(projects).toEqual(["OD1", "OD2"]);
    const docs = (await call("GET", "/odata/Documents", basic(key))).body.value.map((d: { Name: string }) => d.Name);
    expect(docs).toEqual(["Acik-plan.pdf"]);
    const issues = (await call("GET", "/odata/Issues?$select=ProjectCode", basic(key))).body.value;
    expect(new Set(issues.map((i: { ProjectCode: string }) => i.ProjectCode))).toEqual(new Set(["OD1", "OD2"]));
    expect((await call("GET", `/odata/Issues?$filter=ProjectId eq '${p3}'`, basic(key))).body.value).toEqual([]);
    const limited = (await call("GET", "/odata/Issues", basic(limitedKey))).body.value;
    expect(new Set(limited.map((i: { ProjectCode: string }) => i.ProjectCode))).toEqual(new Set(["OD1"]));
  });

  it("supports $filter, $select, $top/$skip with nextLink and $count; rejects bad queries", async () => {
    const page = await call("GET", `/odata/Issues?$filter=ProjectId eq '${p1}' and Status eq 'open'&$select=Number,Title&$top=2&$count=true`, bearer(key));
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body["@odata.count"]).toBe(3);
    expect(page.body.value).toHaveLength(2);
    expect(Object.keys(page.body.value[0]).sort()).toEqual(["Number", "Title"]);
    expect(page.body["@odata.nextLink"]).toContain("%24skip=2");
    expect((await call("GET", "/odata/Issues?$filter=Title gt 'a'", bearer(key))).status).toBe(400);
    expect((await call("GET", "/odata/Issues?$select=Secret", bearer(key))).status).toBe(400);
    expect((await call("GET", "/odata/Issues?$top=-1", bearer(key))).status).toBe(400);
    expect((await call("GET", "/odata/Users", bearer(key))).status).toBe(404);
  });

  it("audits every read and stops when switched off", async () => {
    const reads = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "odata.read")));
    expect(reads.length).toBeGreaterThan(3);
    await admin("PUT", "/admin/privacy/connections/odata", { enabled: false });
    expect((await call("GET", "/odata/Projects", bearer(key))).status).toBe(404);
  });
});
