// Users created by the CSV import (#207): the password comes from the administrator's file, is never
// stored on the audit log or echoed in an error, and the person must replace it at the first sign-in.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
const TEMP = "Gecici-Parola-9271";
const URL = "/api/v1";

describe("administration users: CSV import password handling", () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let dir: string;
  let admin: { cookie: string };

  const login = async (email: string, password: string) => {
    const res = await app.inject({ method: "POST", url: `${URL}/auth/login`, payload: { email, password } });
    return { res, cookie: res.statusCode === 200 ? `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}` : "" };
  };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sk-csvusers-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dir, "storage"));
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
    await handle.db.insert(users).values({ email: "admin@sk.test", name: "Admin", isAdmin: true, passwordHash: await hashPassword(PW) });
    admin = { cookie: (await login("admin@sk.test", PW)).cookie };
  });
  afterAll(async () => {
    await app.close();
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("forces a password change at first sign-in and keeps the password out of audit and responses", async () => {
    const created = await app.inject({
      method: "POST",
      url: `${URL}/users`,
      headers: { cookie: admin.cookie },
      payload: { email: "neu@sk.test", name: "Neu", password: TEMP, companyId: null, isAdmin: false, mustChangePassword: true },
    });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.body).not.toContain(TEMP);
    const audits = await handle.db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(TEMP);

    const first = await login("neu@sk.test", TEMP);
    expect(first.res.statusCode).toBe(200);
    expect(first.res.json().mustChangePassword).toBe(true);
    // Until it is changed, every other route is refused.
    const blocked = await app.inject({ method: "GET", url: `${URL}/projects`, headers: { cookie: first.cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code ?? blocked.json().error).toContain("password_change_required");

    const changed = await app.inject({
      method: "POST",
      url: `${URL}/auth/password`,
      headers: { cookie: first.cookie },
      payload: { currentPassword: TEMP, newPassword: "Eigenes-Passwort-5530" },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await app.inject({ method: "GET", url: `${URL}/auth/me`, headers: { cookie: first.cookie } })).json().mustChangePassword).toBe(false);
  });

  it("does not echo a rejected password", async () => {
    const weak = "password1234";
    const res = await app.inject({
      method: "POST",
      url: `${URL}/users`,
      headers: { cookie: admin.cookie },
      payload: { email: "weak@sk.test", name: "Weak", password: weak, companyId: null, isAdmin: false, mustChangePassword: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(weak);
    expect(JSON.stringify(await handle.db.select().from(auditLog))).not.toContain(weak);
  });
});
