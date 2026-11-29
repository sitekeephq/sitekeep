/**
 * Assignee shown the same way in Bugün, the Sorunlar list and the detail (#206): an issue assigned to a
 * company (no person) is "assigned to me" for that company's members and the list says which
 * company; an assignee who left the project still has a name.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { issues, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-assignee-"));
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

async function client(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: r.statusCode, body: r.body ? r.json() : null };
  };
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), patch: (u: string, p: unknown) => call("PATCH", u, p), del: (u: string) => call("DELETE", u) };
}

describe("issue assignee", () => {
  it("company and person assignees agree between Bugün, the list and the detail", async () => {
    const admin = await client("admin@7d.test");
    const company = (await admin.post("/companies", { name: "Saha Yapı" })).body.id as string;
    for (const [email, name] of [["ayse@7d.test", "Ayşe"], ["bora@7d.test", "Bora"]])
      expect((await admin.post("/users", { email, name, password: PW, companyId: company })).status).toBe(200);
    const pid = (await admin.post("/projects", { code: "ASG", name: "Atama" })).body.id as string;
    for (const email of ["ayse@7d.test", "bora@7d.test"]) expect((await admin.post(`/projects/${pid}/members`, { email })).status).toBe(200);
    const ayse = await client("ayse@7d.test");

    // To the company, no person (as BCF imports and the clash → issue flow may leave it).
    const toCompany = await admin.post(`/projects/${pid}/issues`, { title: "Firmaya", assigneeCompanyId: company });
    expect(toCompany.status, JSON.stringify(toCompany.body)).toBe(200);
    const [bora] = await handle.db.select().from(users).where(eq(users.email, "bora@7d.test"));
    const toBora = await admin.post(`/projects/${pid}/issues`, { title: "Bora'ya", assigneeUserId: bora!.id });
    expect(toBora.status).toBe(200);

    const today = await ayse.get(`/projects/${pid}/today`);
    expect(today.status, JSON.stringify(today.body)).toBe(200);
    const mineInToday = (today.body.mine.issues as { title: string }[]).map((r) => r.title);
    expect(mineInToday).toEqual(["Firmaya"]);
    // The list's "assigned to me" is the same set.
    const mineInList = (await ayse.get(`/projects/${pid}/issues?assignedToMe=1`)).body as { title: string; assigneeCompanyId: string | null }[];
    expect(mineInList.map((i) => i.title)).toEqual(mineInToday);
    expect(mineInList[0]!.assigneeCompanyId).toBe(company);

    // Bora leaves the project: the issue still names him.
    expect((await admin.del(`/projects/${pid}/members/${bora!.id}`)).status).toBe(200);
    const detail = await admin.get(`/projects/${pid}/issues/${toBora.body.id}`);
    expect(detail.body).toMatchObject({ assigneeUserId: bora!.id, assigneeName: "Bora" });
    const listed = ((await admin.get(`/projects/${pid}/issues`)).body as { id: string; assigneeName?: string }[]).find((i) => i.id === toBora.body.id);
    expect(listed?.assigneeName).toBe("Bora");

    // Choosing a person in the detail replaces the company.
    const [row] = await handle.db.select().from(issues).where(eq(issues.id, toCompany.body.id));
    const [ayseRow] = await handle.db.select().from(users).where(eq(users.email, "ayse@7d.test"));
    const moved = await admin.patch(`/projects/${pid}/issues/${row!.id}`, { assigneeUserId: ayseRow!.id, assigneeCompanyId: null });
    expect(moved.body).toMatchObject({ assigneeUserId: ayseRow!.id, assigneeCompanyId: null, assigneeName: "Ayşe" });
  });
});
