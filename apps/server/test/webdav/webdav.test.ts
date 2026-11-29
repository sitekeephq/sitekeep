/**
 * Read-only WebDAV desktop view (#207 P3): off by default, API key as Basic password only, PROPFIND lists only
 * member projects and visible folders/files, GET honours download rights and is audited, writes answer 405.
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-dav-"));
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

async function call(method: string, url: string, headers: Record<string, string> = {}, payload?: unknown) {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers, payload: payload as string });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
const basic = (key: string) => ({ authorization: `Basic ${Buffer.from(`me:${key}`).toString("base64")}` });

describe("WebDAV desktop view", () => {
  let adminCookie = "", key = "", viewOnlyKey = "";
  const admin = (m: string, u: string, p?: unknown) =>
    app.inject({ method: m as "GET", url: `/api/v1${u}`, headers: { cookie: adminCookie }, payload: p as object }).then((r) => ({ status: r.statusCode, body: r.body ? r.json() : null }));

  it("sets up a project with an open, a view-only and a hidden folder", async () => {
    adminCookie = await login("admin@7d.test");
    const ids: Record<string, string> = {};
    for (const k of ["reader", "viewer"]) ids[k] = (await admin("POST", "/users", { email: `${k}@dav.test`, name: k, password: PW })).body.id;
    const p = (await admin("POST", "/projects", { code: "DAV", name: "Dav" })).body;
    await admin("POST", "/projects", { code: "DAVX", name: "Başka" });
    for (const k of ["reader", "viewer"]) await admin("POST", `/projects/${p.id}/members`, { email: `${k}@dav.test` });
    const root = (await admin("GET", `/projects/${p.id}/folders/${p.rootFolderId}/contents`)).body.folders[0];
    const mk = async (name: string) => (await admin("POST", `/projects/${p.id}/folders`, { parentId: root.id, name })).body.id;
    const open = await mk("Açık Klasör");
    const secret = await mk("Gizli");
    const grant = await admin("PUT", `/projects/${p.id}/folders/${open}/permissions`, {
      entries: [
        { subjectType: "user", subjectId: ids.reader, level: "view_download" },
        { subjectType: "user", subjectId: ids.viewer, level: "view" },
      ],
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    // "Gizli": no grant for the two (the parent WIP folder only leads to "Açık Klasör").
    for (const [folder, name] of [[open, "Plan A.pdf"], [secret, "Gizli.pdf"]] as const) {
      const form = new FormData();
      form.append("file", new Blob(["%PDF-1.4 icerik"]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const r = await app.inject({ method: "POST", url: `/api/v1/projects/${p.id}/folders/${folder}/files`, headers: { cookie: adminCookie, "content-type": req.headers.get("content-type")! }, payload: Buffer.from(await req.arrayBuffer()) });
      expect(r.statusCode, r.body).toBe(200);
    }
    // Plain members may make their own keys under the "everyone" policy.
    await admin("PUT", "/admin/settings/mcp", { tokenCreators: "everyone" });
    const readerCookie = await login("reader@dav.test");
    key = (await app.inject({ method: "POST", url: "/api/v1/auth/tokens", headers: { cookie: readerCookie }, payload: { name: "Masaüstü", scope: "read" } })).json().token;
    const viewerCookie = await login("viewer@dav.test");
    viewOnlyKey = (await app.inject({ method: "POST", url: "/api/v1/auth/tokens", headers: { cookie: viewerCookie }, payload: { name: "Masaüstü", scope: "read" } })).json().token;
    expect(key).toMatch(/^sitekeep_/);
  });

  it("is off by default (404) and only a system administrator turns it on", async () => {
    expect((await call("PROPFIND", "/dav/", { ...basic(key), depth: "1" })).status).toBe(404);
    const on = await admin("PUT", "/admin/privacy/connections/webdav", { enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.find((c: { id: string }) => c.id === "webdav")).toMatchObject({ enabled: true, location: "inbound" });
  });

  it("asks for credentials and never takes a session token as the password", async () => {
    const r = await call("PROPFIND", "/dav/", { depth: "1" });
    expect(r.status).toBe(401);
    expect(String(r.headers["www-authenticate"])).toMatch(/^Basic/);
    expect((await call("PROPFIND", "/dav/", { ...basic(adminCookie.split("=")[1]!), depth: "1" })).status).toBe(401);
    const opt = await call("OPTIONS", "/dav/", basic(key));
    expect(opt.status).toBe(200);
    expect(opt.headers.dav).toBe("1");
  });

  it("lists only member projects and visible folders and files", async () => {
    const root = await call("PROPFIND", "/dav/", { ...basic(key), depth: "1" });
    expect(root.status).toBe(207);
    expect(root.body).toContain("/api/v1/dav/DAV/");
    expect(root.body).not.toContain("DAVX");
    const proj = await call("PROPFIND", "/dav/DAV/", { ...basic(key), depth: "1", "content-type": "application/xml" }, '<?xml version="1.0"?><propfind xmlns="DAV:"><allprop/></propfind>');
    expect(proj.status, proj.body).toBe(207);
    const top = decodeURIComponent(proj.body.match(/<D:href>([^<]+)<\/D:href>/g)!.slice(1)[0]!.replace(/<\/?D:href>/g, ""));
    const sub = await call("PROPFIND", top.replace("/api/v1", ""), { ...basic(key), depth: "1" });
    expect(sub.status).toBe(207);
    expect(sub.body).toContain("Açık Klasör");
    expect(sub.body).not.toContain("Gizli");
    expect((await call("PROPFIND", "/dav/DAVX/", { ...basic(key), depth: "1" })).status).toBe(404);
    expect((await call("PROPFIND", "/dav/", { ...basic(key), depth: "infinity" })).status).toBe(403);
  });

  it("downloads with download rights (audited), refuses view-only, refuses every write", async () => {
    const sub = await call("PROPFIND", "/dav/DAV/", { ...basic(key), depth: "1" });
    const rootHref = decodeURIComponent(sub.body.match(/<D:href>([^<]+)<\/D:href>/g)![1]!.replace(/<\/?D:href>/g, "")).replace("/api/v1", "");
    const file = `${rootHref}${encodeURIComponent("Açık Klasör")}/${encodeURIComponent("Plan A.pdf")}`;
    const got = await call("GET", file, basic(key));
    expect(got.status, got.body).toBe(200);
    expect(got.body).toBe("%PDF-1.4 icerik");
    expect((await call("HEAD", file, basic(key))).status).toBe(200);
    expect((await call("GET", file, basic(viewOnlyKey))).status).toBe(403);
    expect((await call("GET", `${rootHref}Gizli/Gizli.pdf`, basic(key))).status).toBe(404);
    // A read key is refused by the key scope (403); any other caller by the read-only view (405).
    for (const m of ["PUT", "DELETE", "MKCOL", "MOVE", "COPY", "LOCK", "PROPPATCH"]) expect([403, 405], m).toContain((await call(m, file, basic(key))).status);
    expect((await call("PUT", file, { cookie: adminCookie })).status).toBe(405);
    const audited = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "file.downloaded")));
    expect(audited.some((r) => (r.details as { via?: string }).via === "webdav")).toBe(true);
  });

  it("is gone when switched off", async () => {
    await admin("PUT", "/admin/privacy/connections/webdav", { enabled: false });
    expect((await call("PROPFIND", "/dav/", { ...basic(key), depth: "1" })).status).toBe(404);
  });
});
