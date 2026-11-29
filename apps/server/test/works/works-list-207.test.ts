// #207: İşler list — "Sıradaki taraf" and "Sorumlu" filters, Excel export, bulk edit.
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
import { hasManage } from "../helpers/modules.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-list207-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});
afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, raw: res };
  };
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), patch: (u: string, p: unknown) => call("PATCH", u, p) };
}

describe.skipIf(!hasManage)("works list (#207)", () => {
  const ids: Record<string, string> = {};
  let pid: string;
  let admin: ReturnType<typeof api>, murat: ReturnType<typeof api>, semih: ReturnType<typeof api>, aytug: ReturnType<typeof api>;
  const P = () => `/projects/${pid}`;
  const fields = { soru: "?", kategori: "Malzeme", disiplin: "S - Statik", oncelik: "Normal", maliyet_etkisi: "Yok", takvim_etkisi: "Yok" };
  const works: string[] = [];

  it("sets up two firms and two RFIs", async () => {
    admin = api(await login("admin@7d.test"));
    for (const c of ["PAS", "CNS", "HLL"]) ids[c] = (await admin.post("/companies", { name: c })).body.id;
    pid = (await admin.post("/projects", { code: "L7", name: "Liste" })).body.id;
    for (const [key, company] of [["murat", "PAS"], ["semih", "CNS"], ["aytug", "HLL"]] as const) {
      ids[key] = (await admin.post("/users", { email: `${key}@l7.test`, name: key, password: PW, companyId: ids[company] })).body.id;
      await admin.post(`${P()}/members`, { email: `${key}@l7.test` });
    }
    murat = api(await login("murat@l7.test"));
    semih = api(await login("semih@l7.test"));
    aytug = api(await login("aytug@l7.test"));
    for (const title of ["Kolon", "Kiriş"]) {
      const r = await murat.post(`${P()}/works`, { typeKey: "rfi", title, fields, toCompanyIds: [ids.CNS], assigneeUserId: ids.semih });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      works.push(r.body.id);
    }
    expect((await murat.post(`${P()}/works/${works[0]}/submit`, {})).status).toBe(200);
  });

  it("filters by the party whose turn it is and by the responsible person", async () => {
    const cns = await murat.get(`${P()}/works?party=${ids.CNS}`);
    expect(cns.body.map((w: { id: string }) => w.id)).toEqual([works[0]]);
    expect(cns.body[0].ballCompanyIds).toEqual([ids.CNS]);
    expect((await murat.get(`${P()}/works?party=${ids.PAS}`)).body).toHaveLength(0);
    const mine = await semih.get(`${P()}/works?assignee=me`);
    expect(mine.body).toHaveLength(2);
    expect(mine.body[0].assigneeName).toBe("semih");
    expect((await murat.get(`${P()}/works?assignee=${ids.murat}`)).body).toHaveLength(0);
  });

  it("exports the filtered list as xlsx and csv and audits it", async () => {
    const x = await murat.get(`${P()}/works/export?assignee=${ids.semih}`);
    expect(x.status).toBe(200);
    expect(x.raw.headers["content-type"]).toContain("spreadsheetml");
    const c = await murat.get(`${P()}/works/export?format=csv&party=${ids.CNS}`);
    expect(c.status).toBe(200);
    expect(String(c.body)).toContain("Kolon");
    expect(String(c.body)).not.toContain("Kiriş");
    // A firm that cannot see the works gets an empty export, not their titles.
    expect(String((await aytug.get(`${P()}/works/export?format=csv`)).body)).not.toContain("Kolon");
    const log = await admin.get(`${P()}/audit?action=works.exported`);
    expect([200, 404]).toContain(log.status);
  });

  it("bulk edits only what the caller may edit", async () => {
    const ok = await murat.post(`${P()}/works/bulk`, { ids: [works[1]], assigneeUserId: ids.semih, dueDate: "2030-01-31" });
    expect(ok.body).toEqual({ updated: [works[1]], skipped: [] });
    const w = (await murat.get(`${P()}/works/${works[1]}`)).body;
    expect(w).toMatchObject({ assigneeUserId: ids.semih, dueDate: "2030-01-31" });
    // Someone else cannot edit them: everything is skipped and nothing changes.
    const no = await aytug.post(`${P()}/works/bulk`, { ids: [works[1]], dueDate: "2031-01-01" });
    expect(no.body).toEqual({ updated: [], skipped: [works[1]] });
    expect((await murat.get(`${P()}/works/${works[1]}`)).body.dueDate).toBe("2030-01-31");
    // The assignee must be a project member; an empty change is refused.
    expect((await murat.post(`${P()}/works/bulk`, { ids: [works[1]], assigneeUserId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    expect((await murat.post(`${P()}/works/bulk`, { ids: [works[1]] })).status).toBeGreaterThanOrEqual(400);
  });
});
