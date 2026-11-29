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

const PW = "Sifre-1234567";
const URL = "/api/v1";

describe("administration user list: Son giriş", () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sk-lastlogin-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dir, "storage"));
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
    const passwordHash = await hashPassword(PW);
    await handle.db.insert(users).values([
      { email: "admin@sk.test", name: "Admin", isAdmin: true, passwordHash },
      { email: "never@sk.test", name: "Never", passwordHash },
    ]);
  });
  afterAll(async () => {
    await app.close();
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows the newest sign-in per person to administrators, null for nobody who never signed in", async () => {
    const res = await app.inject({ method: "POST", url: `${URL}/auth/login`, payload: { email: "admin@sk.test", password: PW } });
    expect(res.statusCode).toBe(200);
    const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
    const list = await app.inject({ method: "GET", url: `${URL}/users`, headers: { cookie } });
    const rows = list.json() as { email: string; lastLoginAt: string | null }[];
    expect(rows.find((u) => u.email === "admin@sk.test")!.lastLoginAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(rows.find((u) => u.email === "never@sk.test")!.lastLoginAt).toBeNull();
  });
});
