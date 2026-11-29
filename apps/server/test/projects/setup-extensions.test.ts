// Module steps of the set-up wizard (SDK 0.23.0, docs/features/PROJECT_SETUP_WIZARD.md → Module steps):
// the dry run asks the step's check, create applies it after the project exists with the real folder ids
// and states, a failing step keeps the project, a step of a module that is not on is skipped, and a request
// without steps (Community) is answered as before.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, folders, projects, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { registerSetupExtensionForTests } from "../../src/projects/setup-extensions.js";
import type { ProjectSetupApplyContext } from "../../src/sdk/module.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let cookie: string;
const PW = "Sifre-1234567";
const applied: ProjectSetupApplyContext[] = [];
const off: (() => void)[] = [];

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-setup-ext-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@ext.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@ext.test", password: PW } });
  cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  off.push(
    registerSetupExtensionForTests("testmod", {
      id: "testmod.link",
      async check({ value, folders: list }) {
        const v = value as { folder?: string };
        const known = list.some((f) => f.path === v.folder);
        return { errors: known ? [] : [`unknown folder ${v.folder}`], warnings: ["sends data to the test service"] };
      },
      async apply(ctx) {
        applied.push(ctx);
        return { status: "applied", notes: ["linked"] };
      },
    }),
    registerSetupExtensionForTests("testmod", {
      id: "testmod.broken",
      async apply() {
        throw new Error("service down");
      },
    }),
  );
});

afterAll(async () => {
  for (const f of off) f();
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const post = async (url: string, payload: unknown) => {
  const res = await app.inject({ method: "POST", url: `/api/v1${url}`, headers: { cookie, "accept-language": "en" }, payload: payload as object });
  return { status: res.statusCode, body: res.json() as any };
};

const base = { templateId: "iso19650-yapim-en", language: "en", slotCompanies: {} };

describe("module steps of the set-up wizard", () => {
  it("checks a step in the dry run with the template's folders and their states", async () => {
    const bad = await post("/projects/setup/preview", { ...base, code: "EXT0", extensions: { "testmod.link": { folder: "NOPE" } } });
    expect(bad.status).toBe(200);
    expect(bad.body.ok).toBe(false);
    expect(bad.body.errors).toContain("unknown folder NOPE");
    const shared = (await post("/projects/setup/preview", { ...base, code: "EXT0" })).body.tree as { name: string }[];
    expect(shared.length).toBeGreaterThan(0);
  });

  it("applies the step after the project exists, with real folder ids and ISO states", async () => {
    const r = await post("/projects/from-template", { ...base, code: "EXT1", name: "Ext 1", extensions: { "testmod.link": { folder: "20-SHARED" }, "testmod.broken": {}, "other.step": { x: 1 } } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const ext = Object.fromEntries((r.body.extensions as { id: string }[]).map((e) => [e.id, e]));
    expect(ext["testmod.link"]).toMatchObject({ module: "testmod", status: "applied", notes: ["linked"] });
    // A failing step is reported; the project stays.
    expect(ext["testmod.broken"]).toMatchObject({ status: "failed", notes: ["service down"] });
    // No module has it: skipped, not an error.
    expect(ext["other.step"]).toMatchObject({ module: null, status: "skipped" });
    const ctx = applied.at(-1)!;
    expect(ctx.projectId).toBe(r.body.id);
    expect(ctx.deps?.db).toBeTruthy();
    const rows = await handle.db.select().from(folders).where(eq(folders.projectId, r.body.id));
    const withState = ctx.folders.filter((f) => f.state);
    expect(withState.length).toBeGreaterThan(0);
    for (const f of withState) expect(rows.some((row) => row.id === f.id)).toBe(true);
    expect(new Set(withState.map((f) => f.state))).toEqual(expect.objectContaining(new Set(["wip", "shared", "published"])));
    const [entry] = await handle.db.select().from(auditLog).where(eq(auditLog.action, "project.created_from_template"));
    expect(JSON.stringify(entry!.details)).toContain("testmod.link");
  });

  it("answers a request without module steps as before", async () => {
    const r = await post("/projects/from-template", { ...base, code: "EXT2", name: "Ext 2" });
    expect(r.status).toBe(200);
    expect(r.body.extensions).toEqual([]);
    expect((await handle.db.select().from(projects).where(eq(projects.code, "EXT2"))).length).toBe(1);
  });
});
