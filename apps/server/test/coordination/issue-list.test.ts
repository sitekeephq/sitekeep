// Issues without a model (document-only projects): create with document links, delete with
// permission checks and an audit entry.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-issue-list-"));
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

function client(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
  };
}

describe("issue list: bulk edit and export", () => {
  let admin: ReturnType<typeof client>;
  let ayse: ReturnType<typeof client>;
  let bora: ReturnType<typeof client>;
  let pid: string;
  let boraId: string;
  let a1: string;
  let b1: string;

  beforeAll(async () => {
    admin = client(await login("admin@7d.test"));
    for (const [email, name] of [["ayse@7d.test", "Ayşe"], ["bora@7d.test", "Bora"]]) {
      const u = await admin.post("/users", { email, name, password: PW });
      if (email.startsWith("bora")) boraId = u.body.id;
    }
    pid = (await admin.post("/projects", { code: "ISL", name: "Liste" })).body.id;
    for (const email of ["ayse@7d.test", "bora@7d.test"]) await admin.post(`/projects/${pid}/members`, { email });
    ayse = client(await login("ayse@7d.test"));
    bora = client(await login("bora@7d.test"));
    a1 = (await ayse.post(`/projects/${pid}/issues`, { title: "Ayşe'nin sorunu" })).body.id;
    b1 = (await bora.post(`/projects/${pid}/issues`, { title: "Bora'nın sorunu" })).body.id;
  });

  it("edits the issues the caller may edit and reports the rest", async () => {
    const r = await ayse.post(`/projects/${pid}/issues/bulk`, { ids: [a1, b1], patch: { status: "in_progress", priority: "high", assigneeUserId: boraId } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.updated).toEqual([a1]);
    expect(r.body.skipped).toEqual([expect.objectContaining({ id: b1, reason: "no_permission" })]);
    expect((await ayse.get(`/projects/${pid}/issues/${a1}`)).body).toMatchObject({ status: "in_progress", priority: "high", assigneeUserId: boraId });
    expect((await ayse.get(`/projects/${pid}/issues/${b1}`)).body.status).toBe("open");
    const audits = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "issue.updated"), eq(auditLog.targetId, a1)));
    expect(audits[0]!.details).toMatchObject({ bulk: true, status: "in_progress" });
    // The assignee (Bora) may now edit it too, an administrator may edit both.
    expect((await admin.post(`/projects/${pid}/issues/bulk`, { ids: [a1, b1], patch: { dueDate: "2026-12-31" } })).body.updated).toHaveLength(2);
  });

  it("validates the patch", async () => {
    expect((await ayse.post(`/projects/${pid}/issues/bulk`, { ids: [a1], patch: {} })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues/bulk`, { ids: [], patch: { status: "closed" } })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues/bulk`, { ids: [a1], patch: { assigneeUserId: "00000000-0000-4000-8000-000000000000" } })).status).toBe(400);
  });

  it("exports the list as xlsx and csv, optionally only the given rows", async () => {
    const x = await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/issues/export?format=xlsx`, headers: { cookie: await login("ayse@7d.test") } });
    expect(x.statusCode).toBe(200);
    expect(x.headers["content-type"]).toContain("spreadsheetml");
    expect(x.rawPayload.subarray(0, 2).toString()).toBe("PK");
    const c = await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/issues/export?format=csv&ids=${a1}`, headers: { cookie: await login("ayse@7d.test") } });
    expect(c.statusCode).toBe(200);
    expect(c.body).toContain("Ayşe'nin sorunu");
    expect(c.body).not.toContain("Bora'nın sorunu");
    expect(c.body).toContain("31.12.2026");
    const bad = await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/issues/export?format=pdf`, headers: { cookie: await login("ayse@7d.test") } });
    expect(bad.statusCode).toBe(400);
  });
  it("applies the list filters server-side, also beyond 200 matches, and stays within the project", async () => {
    const pid2 = (await admin.post("/projects", { code: "BIG", name: "Cok" })).body.id;
    await admin.post(`/projects/${pid2}/members`, { email: "ayse@7d.test" });
    const ayse2 = client(await login("ayse@7d.test"));
    const created: string[] = [];
    for (let n = 0; n < 205; n++) created.push((await ayse2.post(`/projects/${pid2}/issues`, { title: `Boru çakışması ${n}` })).body.id);
    await ayse2.post(`/projects/${pid2}/issues`, { title: "Kapı detayı" });
    await ayse2.post(`/projects/${pid2}/issues/bulk`, { ids: created.slice(0, 3), patch: { status: "closed" } });
    const cookie = await login("ayse@7d.test");
    const exp = async (qs: string, ck = cookie) => app.inject({ method: "GET", url: `/api/v1/projects/${pid2}/issues/export?format=csv&${qs}`, headers: { cookie: ck } });
    const all = (await exp("q=" + encodeURIComponent("BORU"))).body;
    expect(all.split("\n").filter((l) => l.includes("Boru çakışması"))).toHaveLength(205);
    expect(all).not.toContain("Kapı detayı");
    const closed = (await exp("q=boru&status=closed")).body;
    expect(closed.split("\n").filter((l) => l.includes("Boru çakışması"))).toHaveLength(3);
    expect((await exp("q=kap%C4%B1")).body).not.toContain("Boru çakışması");
    // Bora is no member of the project: nothing is exported; ids of another project never leak in.
    expect((await exp("q=boru", await login("bora@7d.test"))).statusCode).toBeGreaterThanOrEqual(403);
    const other = await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/issues/export?format=csv&ids=${created[0]}`, headers: { cookie } });
    expect(other.body).not.toContain("Boru çakışması");
    expect((await exp("party=nope")).statusCode).toBe(400);
  }, 60_000);
});
