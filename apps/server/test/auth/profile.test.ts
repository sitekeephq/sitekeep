/** Hesabım → profile card (#207 P3): own data only, projects with roles, title and phone saved, bad phone refused. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-profile-"));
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

async function login(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  return async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: r.statusCode, body: r.body ? r.json() : null };
  };
}

it("returns the caller's own profile with projects and roles, and saves title and phone", async () => {
  const admin = await login("admin@7d.test");
  const company = (await admin("POST", "/companies", { name: "Alfa Yapı" })).body.id;
  expect((await admin("POST", "/users", { email: "ayse@a.test", name: "Ayşe Kaya", password: PW, companyId: company })).status).toBe(200);
  const pid = (await admin("POST", "/projects", { code: "PRF", name: "Profil" })).body.id;
  const archived = (await admin("POST", "/projects", { code: "ARS", name: "Arşiv" })).body.id;
  await admin("POST", `/projects/${pid}/companies`, { companyId: company });
  await admin("POST", `/projects/${archived}/companies`, { companyId: company });
  expect((await admin("POST", `/projects/${pid}/members`, { email: "ayse@a.test" })).status).toBe(200);
  expect((await admin("POST", `/projects/${archived}/members`, { email: "ayse@a.test" })).status).toBe(200);
  await admin("DELETE", `/projects/${archived}`);
  const role = (await admin("POST", `/projects/${pid}/roles`, { name: "Saha Mühendisi", companyId: company })).body.id;
  const uid = ((await admin("GET", `/projects/${pid}/members`)).body as { userId: string; email: string }[]).find((m) => m.email === "ayse@a.test")!.userId;
  expect((await admin("POST", `/projects/${pid}/roles/${role}/members/${uid}`)).status).toBe(200);

  const ayse = await login("ayse@a.test");
  const p = (await ayse("GET", "/me/profile")).body;
  expect(p).toMatchObject({ name: "Ayşe Kaya", email: "ayse@a.test", companyName: "Alfa Yapı", isAdmin: false, title: null, phone: null, twoFactor: false });
  expect(p.lastLoginAt).toBeTruthy();
  expect(p.projects).toEqual([{ id: pid, code: "PRF", name: "Profil", isProjectAdmin: false, companyName: "Alfa Yapı", roles: ["Saha Mühendisi"] }]);
  expect(JSON.stringify(p)).not.toMatch(/password|Hash/i);

  expect((await ayse("PATCH", "/me/profile", { title: "Şantiye Şefi", phone: "+90 532 000 00 00" })).body).toEqual({ title: "Şantiye Şefi", phone: "+90 532 000 00 00" });
  expect((await ayse("GET", "/me/profile")).body.title).toBe("Şantiye Şefi");
  expect((await ayse("PATCH", "/me/profile", { phone: "<script>" })).status).toBe(400);
  expect((await ayse("PATCH", "/me/profile", { name: "Başka" })).status).toBe(400);
  // Other preferences survive.
  await ayse("PATCH", "/me/prefs", { advancedSettings: true });
  expect((await ayse("GET", "/me/profile")).body.phone).toBe("+90 532 000 00 00");
});
