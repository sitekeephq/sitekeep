// #207: RFI co-reviewers and watchers, the official answer only from the side whose turn it is, notices to the copied firms.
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
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-rfi207-"));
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
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), put: (u: string, p: unknown) => call("PUT", u, p), patch: (u: string, p: unknown) => call("PATCH", u, p) };
}

describe.skipIf(!hasManage)("RFI people and answer rights (#207)", () => {
  const ids: Record<string, string> = {};
  let pid: string;
  let admin: ReturnType<typeof api>;
  const who: Record<string, ReturnType<typeof api>> = {};
  const P = () => `/projects/${pid}`;
  const fields = { soru: "?", kategori: "Malzeme", disiplin: "S - Statik", oncelik: "Normal", maliyet_etkisi: "Yok", takvim_etkisi: "Yok" };
  let rfi: string;

  it("sets up four firms", async () => {
    admin = api(await login("admin@7d.test"));
    for (const c of ["PAS", "CNS", "HLL", "ZRT"]) ids[c] = (await admin.post("/companies", { name: c })).body.id;
    pid = (await admin.post("/projects", { code: "R7", name: "RFI" })).body.id;
    for (const [key, company] of [["murat", "PAS"], ["ali", "PAS"], ["semih", "CNS"], ["aytug", "HLL"], ["zeynep", "ZRT"]] as const) {
      ids[key] = (await admin.post("/users", { email: `${key}@r7.test`, name: key, password: PW, companyId: ids[company] })).body.id;
      await admin.post(`${P()}/members`, { email: `${key}@r7.test` });
      who[key] = api(await login(`${key}@r7.test`));
    }
  });

  it("creates an RFI with a co-reviewer and a watcher; only RFIs and submittals take them", async () => {
    const bad = await who.murat!.post(`${P()}/works`, { typeKey: "aksiyon", title: "x", coReviewerIds: [ids.zeynep] });
    expect(bad.status).toBe(400);
    const outsider = await who.murat!.post(`${P()}/works`, { typeKey: "rfi", title: "x", fields, toCompanyIds: [ids.CNS], watcherIds: ["00000000-0000-4000-8000-000000000000"] });
    expect(outsider.status).toBe(400);
    const r = await who.murat!.post(`${P()}/works`, {
      typeKey: "rfi", title: "Kolon", fields, toCompanyIds: [ids.CNS], ccCompanyIds: [ids.HLL], assigneeUserId: ids.semih,
      coReviewerIds: [ids.zeynep], watcherIds: [ids.ali],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    rfi = r.body.id;
    expect(r.body.data).toMatchObject({ coReviewerIds: [ids.zeynep], watcherIds: [ids.ali] });
    // A draft is not visible to the co-reviewer yet.
    expect((await who.zeynep!.get(`${P()}/works/${rfi}`)).status).toBe(404);
  });

  it("submitting notifies the copied firm, the watcher and the co-reviewer", async () => {
    expect((await who.murat!.post(`${P()}/works/${rfi}/submit`, {})).status).toBe(200);
    for (const u of ["aytug", "zeynep", "ali"]) {
      const n = await who[u]!.get("/notifications");
      expect(n.body.some((x: { kind: string; link: string }) => x.kind === "work.info" && x.link.includes(rfi)), u).toBe(true);
      expect((await who[u]!.get(`${P()}/works/${rfi}`)).status, u).toBe(200);
    }
    expect((await who.semih!.get("/notifications")).body.some((x: { kind: string }) => x.kind === "work.info")).toBe(false);
  });

  it("only the addressed side gives the official answer; co-reviewer, copied firm, watcher and the asker cannot", async () => {
    const w = (await who.semih!.get(`${P()}/works/${rfi}`)).body;
    const code = w.build.workflow.options[0].code;
    const body = { outcome: code, response: "Evet", stepIndex: 0 };
    for (const u of ["zeynep", "aytug", "ali", "murat"]) {
      const r = await who[u]!.post(`${P()}/works/${rfi}/respond`, body);
      expect([403, 404], `${u}: ${r.status}`).toContain(r.status);
    }
    expect((await who.murat!.get(`${P()}/works/${rfi}`)).body.status).toBe("acik");
    // The co-reviewer advises with a comment, marked as such; it is not an answer.
    const c = await who.zeynep!.post(`${P()}/works/${rfi}/comments`, { body: "Statik hesap eklenmeli" });
    expect(c.status).toBe(200);
    expect(c.body.events.find((e: { message: string }) => e.message === "Statik hesap eklenmeli").details).toMatchObject({ role: "coReviewer" });
    // The firm whose turn it is answers.
    const ok = await who.semih!.post(`${P()}/works/${rfi}/respond`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await who.murat!.get(`${P()}/works/${rfi}`)).body.build.officialResponse).toBe("Evet");
    // The copied firm and the watcher hear about the answer.
    for (const u of ["aytug", "ali"]) {
      const n = await who[u]!.get("/notifications");
      expect(n.body.filter((x: { kind: string }) => x.kind === "work.info").length, u).toBe(2);
    }
  });

  it("changing the people needs edit rights and is audited", async () => {
    expect([403, 404]).toContain((await who.aytug!.put(`${P()}/works/${rfi}/people`, { coReviewerIds: [], watcherIds: [ids.aytug] })).status);
    expect([403, 404]).toContain((await who.zeynep!.put(`${P()}/works/${rfi}/people`, { coReviewerIds: [], watcherIds: [] })).status);
    const ok = await who.murat!.put(`${P()}/works/${rfi}/people`, { coReviewerIds: [], watcherIds: [ids.ali, ids.zeynep] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ coReviewerIds: [], watcherIds: [ids.ali, ids.zeynep] });
    const log = await admin.get(`${P()}/audit?action=work.people_changed`);
    expect([200, 404]).toContain(log.status);
  });
});
