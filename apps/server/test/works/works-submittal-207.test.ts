// #207: submittal stepped review (Consultant → Designer → Client), Rev+1 on revise, package status from its items.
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
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-sub207-"));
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
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), put: (u: string, p: unknown) => call("PUT", u, p), patch: (u: string, p: unknown) => call("PATCH", u, p), del: (u: string) => call("DELETE", u) };
}
describe.skipIf(!hasManage)("submittal stepped review (#207)", () => {
  const ids: Record<string, string> = {};
  let pid: string;
  let admin: ReturnType<typeof api>;
  const who: Record<string, ReturnType<typeof api>> = {};
  const P = () => `/projects/${pid}`;
  let pkg: string, item1: string, item2: string;
  const fieldsOf = { tur: "MOS - Malzeme Onay", disiplin: "S - Statik" };

  async function answer(user: string, wid: string, kind: string, step: number) {
    const w = (await who[user]!.get(`${P()}/works/${wid}`)).body;
    expect(w.build.workflow.canAct, `${user} can act`).toBe(true);
    const opt = w.build.workflow.options.find((o: { kind: string }) => o.kind === kind);
    const r = await who[user]!.post(`${P()}/works/${wid}/respond`, { outcome: opt.code, stepIndex: step });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const status = async (wid: string) => (await who.murat!.get(`${P()}/works/${wid}`)).body.status;

  it("sets up the Consultant → Designer → Client template on the submittal type", async () => {
    admin = api(await login("admin@7d.test"));
    for (const c of ["CON", "PAS", "DES", "CLI"]) ids[c] = (await admin.post("/companies", { name: c })).body.id;
    pid = (await admin.post("/projects", { code: "S7", name: "Submittal" })).body.id;
    for (const [key, company] of [["murat", "CON"], ["mina", "PAS"], ["dilek", "DES"], ["cemal", "CLI"]] as const) {
      ids[key] = (await admin.post("/users", { email: `${key}@s7.test`, name: key, password: PW, companyId: ids[company] })).body.id;
      await admin.post(`${P()}/members`, { email: `${key}@s7.test` });
      who[key] = api(await login(`${key}@s7.test`));
    }
    const steps = (["mina", "dilek", "cemal"] as const).map((u, i) => ({
      name: ["Müşavir", "Tasarımcı", "İdare"][i], assignees: [{ type: "user", id: ids[u] }], rule: "any", days: 0, outcomes: ["approved", "approved_with_comments", "revise_resubmit", "rejected"],
    }));
    const t = await admin.post(`${P()}/workflow-templates`, { kind: "submittal", name: "Müşavir → Tasarımcı → İdare", steps });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const types = (await who.murat!.get(`${P()}/work-types`)).body as { id: string; key: string }[];
    const item = types.find((x) => x.key === "submittal-kalemi")!;
    const set = await admin.put(`${P()}/work-types/${item.id}`, { defaultWorkflowTemplateId: t.body.id });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  });

  it("a package computes its status from its items, also when items are added or cancelled", async () => {
    pkg = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-paketi", title: "Paket", fields: { bolum: "05 12 00", disiplin: "S - Statik" } })).body.id;
    item1 = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-kalemi", title: "Kalem 1", parentWorkId: pkg, fields: fieldsOf })).body.id;
    item2 = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-kalemi", title: "Kalem 2", parentWorkId: pkg, fields: fieldsOf })).body.id;
    expect(await status(pkg)).toBe("taslak");
    expect((await who.murat!.post(`${P()}/works/${pkg}/submit`, {})).status).toBe(200);
    expect(await status(pkg)).toBe("incelemede");
    // A third item added later does not stay out of the package status.
    const extra = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-kalemi", title: "Kalem 3", parentWorkId: pkg, fields: fieldsOf })).body.id;
    expect(await status(pkg)).toBe("incelemede");
    expect((await who.murat!.patch(`${P()}/works/${extra}`, { status: "iptal" })).status).toBe(200);
    expect(await status(pkg)).toBe("incelemede");
  });

  it("each step belongs to its own party, in order", async () => {
    // Only the consultant can answer the first step.
    const w = (await who.dilek!.get(`${P()}/works/${item1}`)).body;
    expect(w.build.workflow.canAct).toBe(false);
    const wrong = await who.dilek!.post(`${P()}/works/${item1}/respond`, { outcome: "approved", stepIndex: 0 });
    expect([403, 404, 409]).toContain(wrong.status);
    await answer("mina", item1, "approved", 0);
    expect(await status(item1)).toBe("incelemede");
    expect((await who.mina!.post(`${P()}/works/${item1}/respond`, { outcome: "approved", stepIndex: 1 })).status).toBeGreaterThanOrEqual(400);
    await answer("dilek", item1, "approved", 1);
    await answer("cemal", item1, "approved", 2);
    expect(await status(item1)).toBe("onaylandi");
    // One item still in review keeps the package in review.
    expect(await status(pkg)).toBe("incelemede");
  });

  it("'Revise' opens Rev+1 of the same item; the package follows the items", async () => {
    await answer("mina", item2, "revise", 0);
    const after = (await who.murat!.get(`${P()}/works/${item2}`)).body;
    expect(["revize", "taslak"]).toContain(after.status);
    expect(await status(pkg)).toBe("revize");
    expect(after.build.canRevise || after.status === "taslak").toBe(true);
    if (after.build.canRevise) {
      expect((await who.murat!.post(`${P()}/works/${item2}/revise`, {})).status).toBe(200);
    }
    const draft = (await who.murat!.get(`${P()}/works/${item2}`)).body;
    expect(draft.status).toBe("taslak");
    expect(draft.build.rev).toBe(1);
    expect((await who.murat!.post(`${P()}/works/${item2}/submit`, {})).status).toBe(200);
    const again = (await who.murat!.get(`${P()}/works/${item2}`)).body;
    expect(again.build.revisions.map((r: { rev: number }) => r.rev)).toEqual([0, 1]);
    expect(again.build.workflow.stepIndex ?? 0).toBe(0);
    expect(await status(pkg)).toBe("incelemede");
    // The second revision runs the whole chain again and closes the package.
    await answer("mina", item2, "approved", 0);
    await answer("dilek", item2, "approved_with_comments", 1);
    await answer("cemal", item2, "approved", 2);
    expect(await status(item2)).toMatch(/onaylandi|notlu_onay/);
    expect(await status(pkg)).toBe("onaylandi");
  });

  it("submittal items carry the planning fields: required on site, lead time, schedule activity (#207)", async () => {
    const types = (await who.murat!.get(`${P()}/work-types`)).body as { key: string; fields: { key: string; type: string }[] }[];
    const item = types.find((x) => x.key === "submittal-kalemi")!;
    expect(item.fields.filter((f) => ["sahada_gerekli", "temin_suresi", "faaliyet"].includes(f.key)).map((f) => [f.key, f.type])).toEqual([
      ["sahada_gerekli", "date"],
      ["temin_suresi", "number"],
      ["faaliyet", "text"],
    ]);
    const id = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-kalemi", title: "Planlı kalem", fields: { ...fieldsOf, sahada_gerekli: "2027-02-01", temin_suresi: 30, faaliyet: "A1040" } })).body.id;
    const w = (await who.murat!.get(`${P()}/works/${id}`)).body;
    expect(w.fields).toMatchObject({ sahada_gerekli: "2027-02-01", temin_suresi: 30, faaliyet: "A1040" });
  });

  it("'Revise' can send Rev+1 straight back into the review: per action, or by the type's default (#207)", async () => {
    const types = (await who.murat!.get(`${P()}/work-types`)).body as { id: string; key: string }[];
    const itemType = types.find((x) => x.key === "submittal-kalemi")!;
    const mk = async (title: string) => {
      const id = (await who.murat!.post(`${P()}/works`, { typeKey: "submittal-kalemi", title, fields: fieldsOf })).body.id as string;
      expect((await who.murat!.post(`${P()}/works/${id}/submit`, {})).status).toBe(200);
      await answer("mina", id, "revise", 0);
      return id;
    };
    // Per action: resubmit = true.
    const a = await mk("Kalem A");
    expect((await who.murat!.get(`${P()}/works/${a}`)).body.build.autoResubmit).toBe(false);
    const r = await who.murat!.post(`${P()}/works/${a}/revise`, { resubmit: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ resubmitted: true, resubmitError: null });
    const wa = (await who.murat!.get(`${P()}/works/${a}`)).body;
    expect(wa.status).toBe("incelemede");
    expect(wa.build.revisions.map((x: { rev: number }) => x.rev)).toEqual([0, 1]);
    expect(wa.build.revisions.at(-1).status).toBe("running");
    // Type default on; the action may still say no. Only project admins change the type.
    expect((await who.murat!.put(`${P()}/work-types/${itemType.id}`, { settings: { autoResubmit: true } })).status).toBeGreaterThanOrEqual(400);
    const set = await admin.put(`${P()}/work-types/${itemType.id}`, { settings: { autoResubmit: true } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const b = await mk("Kalem B");
    expect((await who.murat!.get(`${P()}/works/${b}`)).body.build.autoResubmit).toBe(true);
    expect((await who.murat!.post(`${P()}/works/${b}/revise`, {})).body.resubmitted).toBe(true);
    expect(await status(b)).toBe("incelemede");
    const c = await mk("Kalem C");
    expect((await who.murat!.post(`${P()}/works/${c}/revise`, { resubmit: false })).body.resubmitted).toBe(false);
    expect(await status(c)).toBe("taslak");
  });
});

