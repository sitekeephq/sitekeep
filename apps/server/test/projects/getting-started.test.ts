// "Başlangıç" list of a new project (#207 §2): five first steps, each turns true when it is done.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { folders, namingStandards, projectMembers, projects, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { gettingStarted } from "../../src/projects/getting-started.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-gs-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  const hash = await hashPassword(PW);
  await handle.db.insert(users).values([
    { email: "admin@7d.test", name: "Admin", passwordHash: hash, isAdmin: true },
    { email: "member@7d.test", name: "Member", passwordHash: hash },
    { email: "outsider@7d.test", name: "Outsider", passwordHash: hash },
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

describe("getting started (#207 §2)", () => {
  it("starts with nothing done and ticks members, folders and naming as they are set up", async () => {
    const cookie = await login("admin@7d.test");
    const created = await app.inject({ method: "POST", url: "/api/v1/projects", headers: { cookie }, payload: { code: "GS1", name: "Başlangıç" } });
    expect(created.statusCode, created.body).toBe(200);
    const pid = created.json().id as string;
    const read = async (c = cookie) => app.inject({ method: "GET", url: `/api/v1/projects/${pid}/getting-started`, headers: { cookie: c } });

    expect((await read()).json()).toEqual({ members: false, folderStructure: false, naming: false, upload: false, review: false });

    const db = handle.db;
    const [member] = await db.select().from(users).where(eq(users.email, "member@7d.test"));
    await db.insert(projectMembers).values({ projectId: pid, userId: member.id });
    const [project] = await db.select().from(projects).where(eq(projects.id, pid));
    // A top-level folder is not a structure yet; one below it is.
    const [top] = await db.select().from(folders).where(eq(folders.parentId, project.rootFolderId!)).limit(1);
    expect(top).toBeTruthy();
    expect((await gettingStarted(db, pid, project.rootFolderId)).folderStructure).toBe(false);
    await db.insert(folders).values({ projectId: pid, parentId: top.id, name: "Mimari" });
    await db.insert(namingStandards).values({ projectId: pid, definition: { fields: [], separator: "-" } as never });

    expect((await read()).json()).toEqual({ members: true, folderStructure: true, naming: true, upload: false, review: false });

    // Members may read it; others may not.
    expect((await read(await login("member@7d.test"))).statusCode).toBe(200);
    expect([403, 404]).toContain((await read(await login("outsider@7d.test"))).statusCode);
  });
});
