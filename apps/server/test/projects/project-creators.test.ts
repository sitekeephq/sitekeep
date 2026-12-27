// Project creators (docs/features/PROJECT_CREATORS.md): users.can_create_projects lets a user who is
// not a system administrator create projects (every creation path), become the new project's
// administrator, and nothing else at system level. Only system administrators set it; audited.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import type { AuditPageDto } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, companies, projectMembers, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";
const ids: Record<"admin" | "creator" | "plain", string> = { admin: "", creator: "", plain: "" };
let ownCompany: string;
let foreignCompany: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-projcreators-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  const [own, foreign] = await handle.db
    .insert(companies)
    .values([{ name: "Customer Co" }, { name: "Foreign Co" }])
    .returning({ id: companies.id });
  ownCompany = own!.id;
  foreignCompany = foreign!.id;
  const hash = await hashPassword(PW);
  const rows = await handle.db
    .insert(users)
    .values([
      { email: "admin@7d.test", name: "Admin", passwordHash: hash, isAdmin: true },
      { email: "creator@7d.test", name: "Customer Contact", passwordHash: hash, companyId: ownCompany },
      { email: "plain@7d.test", name: "Plain Member", passwordHash: hash },
    ])
    .returning({ id: users.id, email: users.email });
  for (const r of rows) ids[r.email.split("@")[0] as keyof typeof ids] = r.id;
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
function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie, "accept-language": "en" }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p?: unknown) => call("PATCH", u, p ?? {}),
  };
}

let admin: ReturnType<typeof api>;
let creator: ReturnType<typeof api>;
let plain: ReturnType<typeof api>;

describe("project creators", () => {
  beforeAll(async () => {
    admin = api(await login("admin@7d.test"));
    creator = api(await login("creator@7d.test"));
    plain = api(await login("plain@7d.test"));
  });

  it("refuses every creation path to a user without the right", async () => {
    for (const c of [creator, plain]) {
      const r = await c.post("/projects", { code: "NO1", name: "No" });
      expect(r.status).toBe(403);
      expect(r.body.message).toMatch(/Can Create Projects/);
      expect((await c.post("/projects/from-template", { code: "NO2", name: "No", templateId: "iso19650-temel" })).status).toBe(403);
      expect((await c.post("/projects/setup/preview", { templateId: "iso19650-temel", code: "NO3" })).status).toBe(403);
      expect((await c.post("/projects/setup/people-file", { fileName: "p.csv", content: "YQ==" })).status).toBe(403);
    }
    expect((await creator.get("/auth/me")).body).toMatchObject({ isAdmin: false, canCreateProjects: false });
  });

  it("lets a system administrator create projects as before", async () => {
    const r = await admin.post("/projects", { code: "ADM1", name: "Admin Project" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.isProjectAdmin).toBe(true);
  });

  it("toggling the right is for system administrators only", async () => {
    expect((await creator.patch(`/users/${ids.creator}`, { canCreateProjects: true })).status).toBe(403);
    expect((await plain.patch(`/users/${ids.creator}`, { canCreateProjects: true })).status).toBe(403);
    expect((await plain.post("/users", { email: "x@7d.test", name: "X", password: PW, canCreateProjects: true })).status).toBe(403);
    const [row] = await handle.db.select().from(users).where(eq(users.id, ids.creator));
    expect(row!.canCreateProjects).toBe(false);
  });

  it("an administrator grants the right; it is audited as a permission change", async () => {
    const r = await admin.patch(`/users/${ids.creator}`, { canCreateProjects: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ canCreateProjects: true, isAdmin: false });
    const [row] = await handle.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "user.updated"), eq(auditLog.targetId, ids.creator)))
      .orderBy(desc(auditLog.at));
    expect(row).toMatchObject({ userId: ids.admin, targetType: "user", details: { canCreateProjects: true } });
    const perms = (await admin.get("/admin/security-log?type=permissions")).body as AuditPageDto;
    expect(perms.entries.map((e) => e.details)).toContainEqual({ canCreateProjects: true });
    // The right is on the current-user payload and in the admin's user list.
    expect((await creator.get("/auth/me")).body).toMatchObject({ isAdmin: false, canCreateProjects: true });
    expect((await admin.get("/users")).body.find((u: any) => u.id === ids.creator)).toMatchObject({ canCreateProjects: true });
  });

  it("a new user can get the right at creation (audited)", async () => {
    const r = await admin.post("/users", { email: "new-creator@7d.test", name: "New Creator", password: PW, canCreateProjects: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ canCreateProjects: true, isAdmin: false });
    const [row] = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "user.created"), eq(auditLog.targetId, r.body.id)));
    expect(row!.details).toEqual({ canCreateProjects: true });
  });

  it("a project creator creates a project and becomes its administrator", async () => {
    const r = await creator.post("/projects", { code: "CUS1", name: "Customer Project" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.isProjectAdmin).toBe(true);
    const [m] = await handle.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, r.body.id), eq(projectMembers.userId, ids.creator)));
    expect(m).toMatchObject({ isProjectAdmin: true, companyId: ownCompany });
    // Sees it in the project list, and only their own projects (no system-wide view).
    const list = (await creator.get("/projects")).body.map((p: any) => p.code);
    expect(list).toContain("CUS1");
    expect(list).not.toContain("ADM1");
  });

  it("a project creator uses the set-up wizard (template), but only with companies they can see", async () => {
    const dry = await creator.post("/projects/setup/preview", { templateId: "bina-veri-merkezi", code: "CUS2", slotCompanies: { idare: ownCompany } });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.ok, JSON.stringify(dry.body.errors)).toBe(true);
    const foreignDry = await creator.post("/projects/setup/preview", { templateId: "bina-veri-merkezi", code: "CUS2", slotCompanies: { idare: foreignCompany } });
    expect(foreignDry.body.ok).toBe(false);
    const foreign = await creator.post("/projects/from-template", { code: "CUS2", name: "x", templateId: "bina-veri-merkezi", slotCompanies: { idare: foreignCompany } });
    expect(foreign.status).toBe(400);
    const r = await creator.post("/projects/from-template", { code: "CUS2", name: "From Template", templateId: "bina-veri-merkezi", slotCompanies: { idare: ownCompany } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.isProjectAdmin).toBe(true);
    // An administrator still puts any company on a role.
    const a = await admin.post("/projects/from-template", { code: "ADM2", name: "x", templateId: "bina-veri-merkezi", slotCompanies: { idare: foreignCompany } });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
  });

  it("a project creator copies a project they administer, not one they do not", async () => {
    const src = (await creator.get("/projects")).body.find((p: any) => p.code === "CUS1");
    const r = await creator.post("/projects/from-project", { sourceProjectId: src.id, code: "CUS3", name: "Copy" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const adminProject = (await admin.get("/projects")).body.find((p: any) => p.code === "ADM1");
    // Not a member of the source: the same answer as an unknown project.
    expect((await creator.post("/projects/from-project", { sourceProjectId: adminProject.id, code: "CUS4", name: "x" })).status).toBe(404);
    expect((await plain.post("/projects/from-project", { sourceProjectId: adminProject.id, code: "CUS5", name: "x" })).status).toBe(403);
  });

  it("the right gives no Administration access", async () => {
    expect((await creator.get("/admin/projects")).status).toBe(403);
    expect((await creator.get("/admin/security-log")).status).toBe(403);
    expect((await creator.post("/companies", { name: "New Co" })).status).toBe(403);
    expect((await creator.patch(`/users/${ids.plain}`, { isAdmin: true })).status).toBe(403);
    expect((await creator.post("/users", { email: "y@7d.test", name: "Y", password: PW })).status).toBe(403);
    expect((await creator.post("/project-imports")).status).toBe(403);
    const list = (await creator.get("/users")).body as any[];
    expect(list.every((u) => u.lastLoginAt === undefined)).toBe(true);
  });

  it("revoking the right stops project creation again", async () => {
    expect((await admin.patch(`/users/${ids.creator}`, { canCreateProjects: false })).status).toBe(200);
    expect((await creator.post("/projects", { code: "CUS6", name: "x" })).status).toBe(403);
    // Projects created earlier stay theirs.
    expect((await creator.get("/projects")).body.map((p: any) => p.code)).toEqual(expect.arrayContaining(["CUS1", "CUS2", "CUS3"]));
  });
});
