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
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-foldersearch-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@fs.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  await handle.db.insert(users).values({ email: "guest@fs.test", name: "Guest", passwordHash: await hashPassword(PW) });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
const call = async (cookie: string, method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};

describe("folder search and document view preferences", () => {
  let cookie: string;
  let pid: string;

  it("finds folders by name or path, dotted and dotless I folded, in one request", async () => {
    cookie = await login("admin@fs.test");
    const p = await call(cookie, "POST", "/projects", { code: "FS", name: "Folder search" });
    pid = p.body.id;
    const wip = (await call(cookie, "GET", `/projects/${pid}/folders/${p.body.rootFolderId}/contents`)).body.folders[0];
    const a = (await call(cookie, "POST", `/projects/${pid}/folders`, { parentId: wip.id, name: "Mimari Çizimler" })).body;
    await call(cookie, "POST", `/projects/${pid}/folders`, { parentId: a.id, name: "Kat Planları" });
    await call(cookie, "POST", `/projects/${pid}/folders`, { parentId: wip.id, name: "Statik" });

    const byName = await call(cookie, "GET", `/projects/${pid}/folders/search?q=${encodeURIComponent("ÇİZİM")}`);
    expect(byName.status).toBe(200);
    expect(byName.body.folders.map((f: { name: string }) => f.name)).toEqual(["Mimari Çizimler", "Kat Planları"]);
    // The second hit matched through its path; the path lists the names from the root.
    expect(byName.body.folders[1].path.at(-2)).toBe("Mimari Çizimler");
    expect(byName.body.total).toBe(2);

    const limited = await call(cookie, "GET", `/projects/${pid}/folders/search?q=&limit=2`);
    expect(limited.body.folders).toHaveLength(2);
    expect(limited.body.total).toBeGreaterThan(2);
    const upload = await call(cookie, "GET", `/projects/${pid}/folders/search?q=statik&upload=1`);
    expect(upload.body.folders).toHaveLength(1);
    expect(upload.body.folders[0].canUpload).toBe(true);
  });

  it("shows nothing of a project to a person who is not a member", async () => {
    const guest = await login("guest@fs.test");
    const res = await call(guest, "GET", `/projects/${pid}/folders/search?q=statik`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain("Statik");
  });

  it("remembers the column choice per user and validates it", async () => {
    expect((await call(cookie, "GET", "/me/documents-view")).body).toEqual({ hidden: [], widths: {} });
    const saved = await call(cookie, "PUT", "/me/documents-view", { hidden: ["description", "size", "size"], widths: { name: 480 } });
    expect(saved.status).toBe(200);
    expect((await call(cookie, "GET", "/me/documents-view")).body).toEqual({ hidden: ["description", "size"], widths: { name: 480 } });
    expect((await call(cookie, "PUT", "/me/documents-view", { hidden: [], widths: { name: 5 } })).status).toBe(400);
    // Another user keeps their own.
    const guest = await login("guest@fs.test");
    expect((await call(guest, "GET", "/me/documents-view")).body).toEqual({ hidden: [], widths: {} });
  });
});
