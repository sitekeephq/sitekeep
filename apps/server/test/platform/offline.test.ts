// Offline support on the server (#207): Idempotency-Key on writes, the issue edit conflict (409 with
// the current issue), the offline-mode switch, and the service worker served without HTTP caching.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { idempotencyKeys, issues, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-offline-"));
  const web = path.join(dataDir, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(path.join(web, "index.html"), '<!doctype html><html><head><script type="module" src="/assets/a.js"></script></head></html>');
  writeFileSync(path.join(web, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(path.join(web, "manifest.webmanifest"), "{}");
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), webDist: web });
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
  return async (method: string, url: string, payload?: unknown, key?: string) => {
    const res = await app.inject({
      method: method as "GET",
      url: `/api/v1${url}`,
      headers: { cookie, ...(key && { "idempotency-key": key }) },
      payload: payload as object,
    });
    return { status: res.statusCode, body: res.body ? res.json() : null, replayed: res.headers["idempotent-replayed"] === "true" };
  };
}

describe("offline support", () => {
  let admin: ReturnType<typeof client>;
  let ayse: ReturnType<typeof client>;
  let pid: string;

  beforeAll(async () => {
    admin = client(await login("admin@7d.test"));
    expect((await admin("POST", "/users", { email: "ayse@7d.test", name: "Ayşe", password: PW })).status).toBe(200);
    pid = (await admin("POST", "/projects", { code: "OFF", name: "Saha" })).body.id;
    expect((await admin("POST", `/projects/${pid}/members`, { email: "ayse@7d.test" })).status).toBe(200);
    ayse = client(await login("ayse@7d.test"));
  });

  it("a create replayed with the same key returns the first issue and creates no second one", async () => {
    const key = "offline-test-key-0001";
    const first = await ayse("POST", `/projects/${pid}/issues`, { title: "Çatlak" }, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.replayed).toBe(false);
    const again = await ayse("POST", `/projects/${pid}/issues`, { title: "Çatlak" }, key);
    expect(again.status).toBe(200);
    expect(again.replayed).toBe(true);
    expect(again.body.id).toBe(first.body.id);
    const rows = await handle.db.select().from(issues).where(and(eq(issues.projectId, pid), eq(issues.title, "Çatlak")));
    expect(rows).toHaveLength(1);
    // Without a key every request runs.
    expect((await ayse("POST", `/projects/${pid}/issues`, { title: "Çatlak" })).body.id).not.toBe(first.body.id);
  });

  it("keys are per user, bound to method and path, and validated", async () => {
    const key = "offline-test-key-0002";
    const mine = await ayse("POST", `/projects/${pid}/issues`, { title: "Benim" }, key);
    // Another user with the same key runs their own request.
    const theirs = await admin("POST", `/projects/${pid}/issues`, { title: "Onun" }, key);
    expect(theirs.status).toBe(200);
    expect(theirs.body.id).not.toBe(mine.body.id);
    expect((await ayse("PATCH", `/projects/${pid}/issues/${mine.body.id}`, { title: "x" }, key)).status).toBe(422);
    expect((await ayse("POST", `/projects/${pid}/issues`, { title: "y" }, "short")).status).toBe(400);
  });

  it("a request still running answers 409 in progress; errors of the client are replayed too", async () => {
    const [u] = await handle.db.select().from(users).where(eq(users.email, "ayse@7d.test"));
    await handle.db.insert(idempotencyKeys).values({ userId: u!.id, key: "offline-test-running", method: "POST", path: `/api/v1/projects/${pid}/issues` });
    const busy = await ayse("POST", `/projects/${pid}/issues`, { title: "z" }, "offline-test-running");
    expect(busy.status).toBe(409);
    expect(busy.body.error).toBe("idempotency_in_progress");
    const bad = await ayse("POST", `/projects/${pid}/issues`, { title: "" }, "offline-test-key-0003");
    expect(bad.status).toBe(400);
    const badAgain = await ayse("POST", `/projects/${pid}/issues`, { title: "" }, "offline-test-key-0003");
    expect(badAgain.status).toBe(400);
    expect(badAgain.replayed).toBe(true);
  });

  it("an edit made on an older version answers 409 with the current issue", async () => {
    const created = (await ayse("POST", `/projects/${pid}/issues`, { title: "Sürüm" })).body;
    const changed = await admin("PATCH", `/projects/${pid}/issues/${created.id}`, { title: "Sürüm (yönetici)" });
    expect(changed.status).toBe(200);
    const stale = await ayse("PATCH", `/projects/${pid}/issues/${created.id}`, { title: "Sürüm (saha)", expectedUpdatedAt: created.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.details.current.title).toBe("Sürüm (yönetici)");
    const fresh = await ayse("PATCH", `/projects/${pid}/issues/${created.id}`, { title: "Sürüm (saha)", expectedUpdatedAt: changed.body.updatedAt });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    expect(fresh.body.title).toBe("Sürüm (saha)");
  });

  it("offline mode is on by default and only administrators turn it off", async () => {
    expect((await ayse("GET", "/offline/settings")).body).toEqual({ enabled: true });
    expect((await ayse("PUT", "/admin/settings/offline", { enabled: false })).status).toBe(403);
    expect((await admin("PUT", "/admin/settings/offline", { enabled: false })).body).toEqual({ enabled: false });
    expect((await ayse("GET", "/offline/settings")).body).toEqual({ enabled: false });
    expect((await admin("PUT", "/admin/settings/offline", { enabled: true })).body).toEqual({ enabled: true });
  });

  it("serves the service worker and the manifest from the root without HTTP caching", async () => {
    for (const url of ["/sw.js", "/manifest.webmanifest"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-cache");
    }
    const page = await app.inject({ method: "GET", url: "/home" });
    expect(String(page.headers["content-security-policy"])).toContain("worker-src 'self'");
  });
});
