// Issues without a model (document-only projects): create with document links, delete with
// permission checks and an audit entry.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, issueWatchers, notifications, projectRoles, projects, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-issue-fields-"));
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

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

function client(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
  };
}

describe("issue creation fields", () => {
  let admin: ReturnType<typeof client>;
  let ayse: ReturnType<typeof client>;
  let outsider: ReturnType<typeof client>;
  let pid: string;
  let ayseId: string;
  let boraId: string;
  let roleId: string;

  beforeAll(async () => {
    admin = client(await login("admin@7d.test"));
    for (const [email, name] of [["ayse@7d.test", "Ayşe"], ["bora@7d.test", "Bora"], ["yabanci@7d.test", "Yabancı"]]) {
      const u = await admin.post("/users", { email, name, password: PW });
      if (email.startsWith("bora")) boraId = u.body.id;
      if (email.startsWith("ayse")) ayseId = u.body.id;
    }
    pid = (await admin.post("/projects", { code: "ISF", name: "Alanlar" })).body.id;
    for (const email of ["ayse@7d.test", "bora@7d.test"]) await admin.post(`/projects/${pid}/members`, { email });
    ayse = client(await login("ayse@7d.test"));
    outsider = client(await login("yabanci@7d.test"));
    await handle.db
      .update(projects)
      .set({ settings: { issueFields: [{ name: "Blok", type: "list", options: ["A", "B"] }, { name: "Adet", type: "number" }] } })
      .where(eq(projects.id, pid));
    const [r] = await handle.db.insert(projectRoles).values({ projectId: pid, name: "Şantiye Şefi" }).returning();
    roleId = r!.id;
  });

  it("stores root cause, role, custom fields and watchers; audits them", async () => {
    const r = await ayse.post(`/projects/${pid}/issues`, {
      title: "Çatlak",
      rootCause: "Kür süresi kısa",
      assigneeRoleId: roleId,
      customFields: { Blok: "A", Adet: "3" },
      watcherUserIds: [boraId],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ rootCause: "Kür süresi kısa", assigneeRoleId: roleId, customFields: { Blok: "A", Adet: 3 }, watcherUserIds: [boraId] });
    const got = await ayse.get(`/projects/${pid}/issues/${r.body.id}`);
    expect(got.body.watcherUserIds).toEqual([boraId]);
    expect((await handle.db.select().from(issueWatchers)).length).toBe(1);
    const n = await handle.db.select().from(notifications).where(eq(notifications.userId, boraId));
    expect(n.some((x) => x.kind === "issue.watching")).toBe(true);
    const audits = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "issue.created"), eq(auditLog.targetId, r.body.id)));
    expect(audits[0]!.details).toMatchObject({ watchers: [boraId] });
    // A comment reaches the watcher; an update replaces the list.
    expect((await ayse.post(`/projects/${pid}/issues/${r.body.id}/comments`, { body: "Not" })).status).toBe(200);
    expect((await handle.db.select().from(notifications).where(eq(notifications.userId, boraId))).some((x) => x.kind === "issue.commented")).toBe(true);
  });

  it("rejects unknown fields, bad values, foreign roles and non-member watchers", async () => {
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", customFields: { Yok: "1" } })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", customFields: { Blok: "Z" } })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", customFields: { Adet: "abc" } })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", assigneeRoleId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    const stranger = (await handle.db.select().from(users).where(eq(users.email, "yabanci@7d.test")))[0]!.id;
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", watcherUserIds: [stranger] })).status).toBe(400);
    expect((await outsider.post(`/projects/${pid}/issues`, { title: "x" })).status).toBe(404);
    void ayseId;
  });

  it("Sorun Alanları: administrators define fields; in-use fields are kept; required, checkbox and inactive fields apply (#207)", async () => {
    // Members read, only project administrators write.
    expect((await ayse.get(`/projects/${pid}/issue-fields`)).body.fields.map((f: { name: string }) => f.name)).toEqual(["Blok", "Adet"]);
    expect((await ayse.put(`/projects/${pid}/issue-fields`, { fields: [] })).status).toBe(403);
    // "Blok" has values (from the first test): it cannot be removed, change type or lose option "A".
    expect((await admin.put(`/projects/${pid}/issue-fields`, { fields: [{ name: "Adet", type: "number" }] })).status).toBe(400);
    expect((await admin.put(`/projects/${pid}/issue-fields`, { fields: [{ name: "Blok", type: "text" }] })).status).toBe(400);
    expect((await admin.put(`/projects/${pid}/issue-fields`, { fields: [{ name: "Blok", type: "list", options: ["B"] }] })).status).toBe(400);
    expect((await admin.put(`/projects/${pid}/issue-fields`, { fields: [{ name: "X", type: "text" }, { name: "x", type: "text" }] })).status).toBe(400);
    expect((await admin.put(`/projects/${pid}/issue-fields`, { fields: [{ name: "Liste", type: "list", options: [] }] })).status).toBe(400);

    const saved = await admin.put(`/projects/${pid}/issue-fields`, {
      fields: [
        { name: "Kat", type: "text", required: true },
        { name: "Blok", type: "list", options: ["A", "B", "C"], active: false },
        { name: "Acil", type: "checkbox", required: true },
        { name: "Adet", type: "number", active: false },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.fields).toEqual([
      { name: "Kat", type: "text", required: true, used: 0 },
      { name: "Blok", type: "list", options: ["A", "B", "C"], active: false, used: 1 },
      { name: "Acil", type: "checkbox", used: 0 },
      { name: "Adet", type: "number", active: false, used: 1 },
    ]);
    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "project.issue_fields_updated"));
    expect(audits.at(-1)!.details).toMatchObject({ fields: ["Kat", "Blok", "Acil", "Adet"] });
    expect((await ayse.get(`/projects/${pid}`)).body.issueFields.map((f: { name: string }) => f.name)).toEqual(["Kat", "Blok", "Acil", "Adet"]);

    // Required on a new issue; a checkbox takes a boolean; an inactive field takes no new value.
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "Kat yok" })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", customFields: { Kat: "1", Blok: "C" } })).status).toBe(400);
    expect((await ayse.post(`/projects/${pid}/issues`, { title: "x", customFields: { Kat: "1", Acil: "evet" } })).status).toBe(400);
    const ok = await ayse.post(`/projects/${pid}/issues`, { title: "Tam", customFields: { Kat: "2", Acil: true } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.customFields).toEqual({ Kat: "2", Acil: true });
    // An older issue keeps its value of the inactive field when other fields change; a required field cannot be cleared.
    const list = (await ayse.get(`/projects/${pid}/issues`)).body as { id: string; customFields: Record<string, unknown> }[];
    const old = list.find((i) => i.customFields?.Blok === "A")!;
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${pid}/issues/${old.id}`,
      headers: { cookie: await login("ayse@7d.test") },
      payload: { customFields: { ...old.customFields, Kat: "3" } },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(patch.json().customFields).toMatchObject({ Blok: "A", Kat: "3" });
    const clear = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${pid}/issues/${ok.body.id}`,
      headers: { cookie: await login("ayse@7d.test") },
      payload: { customFields: { Kat: null } },
    });
    expect(clear.statusCode).toBe(400);
  });
});

