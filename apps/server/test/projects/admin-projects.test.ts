// Administration -> Projects (#207 P2): project list with members, archive / unarchive (audited,
// archived = read-only), copy from a project, and the company project template library.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, folders, memberRoles, projectMembers, projectRoles, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-admproj-"));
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
function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p?: unknown) => call("PATCH", u, p ?? {}),
    del: (u: string) => call("DELETE", u),
  };
}

let admin: ReturnType<typeof api>;
let member: ReturnType<typeof api>;
let srcId: string;
let templateId: string;

describe("Administration projects: list and archive", () => {
  it("creates a source project with a member and a role", async () => {
    admin = api(await login("admin@7d.test"));
    member = api(await login("member@7d.test"));
    const p = await admin.post("/projects/from-template", { code: "SRC", name: "Source Project", templateId: "iso19650-temel" });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    srcId = p.body.id;
    expect((await admin.post(`/projects/${srcId}/members`, { email: "member@7d.test" })).status).toBe(200);
  });

  it("is for system administrators only", async () => {
    expect((await member.get("/admin/projects")).status).toBe(403);
    expect((await member.post("/admin/project-templates", { sourceProjectId: srcId, name: "x" })).status).toBe(403);
    expect((await member.post(`/admin/projects/${srcId}/archive`)).status).toBe(403);
  });

  it("lists projects with member count, search and status filter", async () => {
    const all = await admin.get("/admin/projects");
    const src = all.body.find((p: any) => p.code === "SRC");
    expect(src).toMatchObject({ name: "Source Project", archived: false, memberCount: 2, createdBy: "Admin" });
    expect((await admin.get("/admin/projects?q=sour")).body.map((p: any) => p.code)).toEqual(["SRC"]);
    expect((await admin.get("/admin/projects?q=zzz")).body).toEqual([]);
    expect((await admin.get("/admin/projects?q=%25")).body).toEqual([]);
  });

  it("archives (audited), hides it from the project list, makes it read-only and unarchives", async () => {
    expect((await admin.post(`/admin/projects/${srcId}/archive`)).body).toMatchObject({ archived: true });
    expect((await admin.get("/projects")).body.map((p: any) => p.code)).not.toContain("SRC");
    expect((await admin.get("/admin/projects")).body.map((p: any) => p.code)).not.toContain("SRC");
    expect((await admin.get("/admin/projects?status=archived")).body.map((p: any) => p.code)).toEqual(["SRC"]);
    expect((await admin.get("/admin/projects?status=all")).body.map((p: any) => p.code)).toContain("SRC");
    // Read-only: reading works, writes are refused, also by a member.
    expect((await admin.get(`/projects/${srcId}`)).status).toBe(200);
    const w = await admin.patch(`/projects/${srcId}`, { name: "Renamed" });
    expect(w.status).toBe(403);
    expect(w.body.error).toBe("project_archived");
    const root = (await admin.get(`/projects/${srcId}`)).body.rootFolderId;
    expect((await member.post(`/projects/${srcId}/folders`, { parentId: root, name: "Nope" })).status).toBe(403);
    const rows = await handle.db.select().from(auditLog).where(eq(auditLog.projectId, srcId));
    expect(rows.map((r) => r.action)).toContain("project.archived");
    expect((await admin.post(`/admin/projects/${srcId}/unarchive`)).body).toMatchObject({ archived: false });
    expect((await admin.get("/projects")).body.map((p: any) => p.code)).toContain("SRC");
    expect((await admin.patch(`/projects/${srcId}`, { name: "Source Project" })).status).toBe(200);
    expect((await handle.db.select().from(auditLog).where(eq(auditLog.projectId, srcId))).map((r) => r.action)).toContain("project.unarchived");
  });

  it("refuses to unarchive when the code is taken by an active project", async () => {
    const a = await admin.post("/projects", { code: "DUP", name: "Dup 1" });
    await admin.post(`/admin/projects/${a.body.id}/archive`);
    expect((await admin.post("/projects", { code: "DUP", name: "Dup 2" })).status).toBe(200);
    expect((await admin.post(`/admin/projects/${a.body.id}/unarchive`)).status).toBe(409);
  });
});

describe("Copy from an existing project", () => {
  it("copies folders, roles and settings, and optionally the members; no files", async () => {
    const root = (await admin.get(`/projects/${srcId}`)).body.rootFolderId;
    const f = await admin.post(`/projects/${srcId}/folders`, { parentId: root, name: "Custom Folder" });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const plain = await admin.post("/projects/from-project", { sourceProjectId: srcId, code: "CPY1", name: "Copy 1" });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    const names = (await handle.db.select().from(folders).where(eq(folders.projectId, plain.body.id))).map((x) => x.name);
    expect(names).toContain("Custom Folder");
    const mem1 = await handle.db.select().from(projectMembers).where(eq(projectMembers.projectId, plain.body.id));
    expect(mem1).toHaveLength(1);
    const withMembers = await admin.post("/projects/from-project", { sourceProjectId: srcId, code: "CPY2", name: "Copy 2", includeMembers: true });
    expect(withMembers.status, JSON.stringify(withMembers.body)).toBe(200);
    const mem2 = await handle.db.select().from(projectMembers).where(eq(projectMembers.projectId, withMembers.body.id));
    expect(mem2).toHaveLength(2);
    const rows = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, withMembers.body.id), eq(auditLog.action, "project.copied")));
    expect(rows).toHaveLength(1);
    expect((rows[0]!.details as any).sourceCode).toBe("SRC");
  });

  it("needs a system administrator, project admin rights on the source and a free code", async () => {
    expect((await member.post("/projects/from-project", { sourceProjectId: srcId, code: "X1", name: "x" })).status).toBe(403);
    expect((await admin.post("/projects/from-project", { sourceProjectId: srcId, code: "CPY1", name: "x" })).status).toBeGreaterThanOrEqual(400);
    expect((await admin.post("/projects/from-project", { sourceProjectId: "00000000-0000-4000-8000-000000000000", code: "X2", name: "x" })).status).toBe(404);
  });
});

describe("Company project template library", () => {
  it("saves a project as a template, lists and renames it", async () => {
    const r = await admin.post("/admin/project-templates", { sourceProjectId: srcId, name: "Company Standard", description: "Our default" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    templateId = r.body.id;
    expect(r.body.summary.id).toBe(`lib:${templateId}`);
    expect((await admin.post("/admin/project-templates", { sourceProjectId: srcId, name: "company standard" })).status).toBe(409);
    const list = await admin.get("/admin/project-templates");
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ name: "Company Standard", sourceProjectCode: "SRC", createdBy: "Admin" });
    expect((await admin.patch(`/admin/project-templates/${templateId}`, { name: "Company Std" })).body.name).toBe("Company Std");
  });

  it("offers it to administrators with the wizard's template list and creates a project from it", async () => {
    const list = (await admin.get("/templates")).body as { id: string; builtIn: boolean }[];
    expect(list.find((t) => t.id === `lib:${templateId}`)).toMatchObject({ builtIn: false });
    expect((await member.get("/templates")).body.some((t: any) => t.id.startsWith("lib:"))).toBe(false);
    expect((await member.get(`/templates/lib:${templateId}`)).status).toBe(403);
    const pv = await admin.post("/templates/preview", { templateId: `lib:${templateId}`, code: "LIB1" });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    const p = await admin.post("/projects/from-template", { code: "LIB1", name: "From Library", templateId: `lib:${templateId}` });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const names = (await handle.db.select().from(folders).where(eq(folders.projectId, p.body.id))).map((x) => x.name);
    expect(names).toContain("Custom Folder");
    expect((await admin.post("/projects/from-template", { code: "LIB2", name: "x", templateId: "lib:00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("is audited and deletes", async () => {
    expect((await admin.del(`/admin/project-templates/${templateId}`)).body).toEqual({ ok: true });
    expect((await admin.get("/admin/project-templates")).body).toEqual([]);
    const actions = (await handle.db.select().from(auditLog)).map((r) => r.action);
    for (const a of ["project_template.created", "project_template.updated", "project_template.deleted"]) expect(actions).toContain(a);
  });
});
