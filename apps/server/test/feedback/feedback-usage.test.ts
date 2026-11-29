// "Geri bildirim gönder" and the usage count (#207 §11).
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { notifications, usageCounts, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { PAGE_PATTERN } from "../../src/feedback/routes.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";
// 1x1 PNG
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-fb-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  const hash = await hashPassword(PW);
  await handle.db.insert(users).values([
    { email: "admin@7d.test", name: "Admin", passwordHash: hash, isAdmin: true },
    { email: "member@7d.test", name: "Member", passwordHash: hash },
  ]);
});
afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
const call = (cookie: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });

describe("feedback (#207 §11)", () => {
  it("stores a message with its screenshot, tells the administrators, only they read it", async () => {
    const member = await login("member@7d.test");
    const admin = await login("admin@7d.test");
    const sent = await call(member, "POST", "/feedback", { message: "Filtre kayboluyor", page: "projects/:id/issues", screenshot: PNG, client: "Chrome · 1280×720" });
    expect(sent.statusCode, sent.body).toBe(200);
    // An id or a search in the page is refused.
    expect((await call(member, "POST", "/feedback", { message: "x", page: "projects/8c1f/issues?q=ali" })).statusCode).toBe(400);

    const notes = await handle.db.select().from(notifications);
    expect(notes.some((n) => n.kind === "feedback" && n.link?.startsWith("/administration?tab=feedback"))).toBe(true);

    expect((await call(member, "GET", "/admin/feedback")).statusCode).toBe(403);
    const list = (await call(admin, "GET", "/admin/feedback")).json();
    expect(list[0]).toMatchObject({ message: "Filtre kayboluyor", page: "projects/:id/issues", hasScreenshot: true, status: "new", userName: "Member" });
    const shot = await call(admin, "GET", `/admin/feedback/${list[0].id}/screenshot`);
    expect(shot.statusCode).toBe(200);
    expect(shot.headers["content-type"]).toBe("image/png");
    expect((await call(admin, "PATCH", `/admin/feedback/${list[0].id}`, { status: "done" })).statusCode).toBe(200);
    expect((await call(admin, "GET", "/admin/feedback")).json()[0].status).toBe("done");
  });
});

describe("usage count (#207 §11)", () => {
  it("counts nothing while off (the default), counts page patterns per day when on", async () => {
    const member = await login("member@7d.test");
    const admin = await login("admin@7d.test");
    expect((await call(member, "GET", "/usage/enabled")).json()).toEqual({ on: false });
    expect((await call(member, "POST", "/usage", { views: { "projects/:id/issues": 3 }, exits: {} })).statusCode).toBe(204);
    expect(await handle.db.select().from(usageCounts)).toHaveLength(0);

    expect((await call(admin, "PUT", "/admin/privacy/settings", { usageMetrics: true })).statusCode).toBe(200);
    expect((await call(member, "GET", "/usage/enabled")).json()).toEqual({ on: true });
    await call(member, "POST", "/usage", { views: { "projects/:id/issues": 3, home: 1, "projects/123e4567/files": 9 }, exits: { "projects/:id/issues": 1 } });
    await call(member, "POST", "/usage", { views: { "projects/:id/issues": 2 }, exits: {} });

    const report = (await call(admin, "GET", "/admin/usage?days=7")).json();
    expect(report.on).toBe(true);
    expect(report.pages).toEqual([
      { page: "projects/:id/issues", views: 5, exits: 1 },
      { page: "home", views: 1, exits: 0 },
    ]);
    expect(report.daily).toHaveLength(1);
    expect((await call(member, "GET", "/admin/usage")).statusCode).toBe(403);
  });

  it("accepts only page patterns", () => {
    expect(PAGE_PATTERN.test("projects/:id/issues")).toBe(true);
    expect(PAGE_PATTERN.test("administration")).toBe(true);
    expect(PAGE_PATTERN.test("projects/0b6c6f9e-1f2a/issues")).toBe(false);
    expect(PAGE_PATTERN.test("projects/:id/files?q=x")).toBe(false);
    expect(PAGE_PATTERN.test("Projects/:id")).toBe(false);
  });
});
