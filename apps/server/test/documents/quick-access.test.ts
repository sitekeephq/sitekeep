import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, fileVersions, users, workLinks, workTypes, works } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;

const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-quick-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  const jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db
    .insert(users)
    .values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string, password = PW): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password } });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = res.cookies.find((c) => c.name === "cde_session");
  return `cde_session=${cookie!.value}`;
}

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({
      method: method as "GET",
      url: `/api/v1${url}`,
      headers: { cookie },
      payload: payload as object,
    });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, raw: res };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, fileList: { name: string; data: Buffer | string }[], fields: Record<string, string> = {}) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      for (const f of fileList) form.append("file", new Blob([f.data]), f.name);
      const req = new Request("http://x", { method: "POST", body: form });
      const body = Buffer.from(await req.arrayBuffer());
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: body,
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}


describe("Documents (#207 P2): free-form switch, favourites, recent, shared with me, promote a version", () => {
  let admin: ReturnType<typeof api>;
  let murat: ReturnType<typeof api>;
  let semih: ReturnType<typeof api>;
  let pid: string;
  let wipId: string;
  let secretId: string;
  let muratId: string;
  let semihCompany: string;
  let fileId: string;
  let secretFileId: string;
  const P = () => `/projects/${pid}`;

  it("sets up a project", async () => {
    admin = api(await login("admin@7d.test"));
    const poyraz = (await admin.post("/companies", { name: "Poyraz İnşaat" })).body.id;
    semihCompany = (await admin.post("/companies", { name: "Cansu Müşavirlik" })).body.id;
    muratId = (await admin.post("/users", { email: "murat@q.test", name: "Murat", password: PW, companyId: poyraz })).body.id;
    const semihId = (await admin.post("/users", { email: "semih@q.test", name: "Semih", password: PW, companyId: semihCompany })).body.id;
    const p = await admin.post("/projects", { code: "QACC", name: "Hızlı Erişim" });
    pid = p.body.id;
    wipId = (await admin.get(`${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    secretId = (await admin.post(`${P()}/folders`, { parentId: p.body.rootFolderId, name: "Gizli" })).body.id;
    for (const email of ["murat@q.test", "semih@q.test"]) await admin.post(`${P()}/members`, { email });
    await admin.put(`${P()}/folders/${wipId}/permissions`, {
      entries: [
        { subjectType: "user", subjectId: muratId, level: "edit" },
        { subjectType: "user", subjectId: semihId, level: "view_download" },
      ],
    });
    // Murat has no grant on "Gizli" (beside WIP), so he does not see it.
    murat = api(await login("murat@q.test"));
    semih = api(await login("semih@q.test"));
    const up = await murat.upload(`${P()}/folders/${wipId}/files`, [{ name: "plan.txt", data: "v1" }], { attributes: JSON.stringify({ Not: "ilk" }) });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    fileId = up.body.results[0].fileId;
    expect((await murat.upload(`${P()}/folders/${wipId}/files`, [{ name: "plan.txt", data: "v2" }])).status).toBe(200);
    secretFileId = (await admin.upload(`${P()}/folders/${secretId}/files`, [{ name: "gizli.txt", data: "x" }])).body.results[0].fileId;
  });

  it("free-form attributes can be turned off by a project administrator", async () => {
    expect((await murat.get(`${P()}/document-settings`)).body).toEqual({ freeAttributes: true });
    expect((await murat.put(`${P()}/document-settings`, { freeAttributes: false })).status).toBe(403);
    const off = await admin.put(`${P()}/document-settings`, { freeAttributes: false });
    expect(off.body).toEqual({ freeAttributes: false });
    // A new free key is refused; a key the file already has, a legacy code name and removals pass.
    const bad = await murat.patch(`${P()}/files/${fileId}`, { attributes: { Renk: "mavi" } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain("Renk");
    expect((await murat.patch(`${P()}/files/${fileId}`, { attributes: { Not: "ikinci" } })).status).toBe(200);
    expect((await murat.patch(`${P()}/files/${fileId}`, { attributes: { Revizyon: "P02" } })).status).toBe(200);
    const upload = await murat.upload(`${P()}/folders/${wipId}/files`, [{ name: "yeni.txt", data: "n" }], { attributes: JSON.stringify({ Renk: "mavi" }) });
    expect(upload.status).toBe(400);
    expect(upload.body.results[0].errors.join(" ")).toContain("Renk");
    // A defined attribute is still accepted.
    const def = await admin.post(`${P()}/attribute-definitions`, { name: "Renk", type: "list", options: ["mavi", "kırmızı"] });
    await admin.post(`${P()}/folders/${wipId}/attribute-bindings/${def.body.id}`);
    expect((await murat.patch(`${P()}/files/${fileId}`, { attributes: { Renk: "mavi" } })).status).toBe(200);
    expect((await admin.put(`${P()}/document-settings`, { freeAttributes: true })).body).toEqual({ freeAttributes: true });
    expect((await murat.patch(`${P()}/files/${fileId}`, { attributes: { Serbest: "1" } })).status).toBe(200);
    const audit = await handle.db.select().from(auditLog).where(eq(auditLog.action, "project.document_settings_updated"));
    expect(audit).toHaveLength(2);
  });

  it("keeps favourites per user, only of files they can see", async () => {
    expect((await murat.get(`${P()}/quick-files/favourites`)).body).toEqual([]);
    expect((await murat.put(`${P()}/files/${fileId}/favourite`, {})).body).toEqual({ favourite: true });
    expect((await murat.put(`${P()}/files/${fileId}/favourite`, {})).body).toEqual({ favourite: true });
    expect((await murat.put(`${P()}/files/${secretFileId}/favourite`, {})).status).toBe(404);
    expect((await murat.get(`${P()}/favourites`)).body).toEqual([fileId]);
    const list = (await murat.get(`${P()}/quick-files/favourites`)).body;
    expect(list).toMatchObject([{ id: fileId, name: "plan.txt", folderId: wipId, version: 2, favourite: true }]);
    expect((await admin.get(`${P()}/quick-files/favourites`)).body).toEqual([]);
    expect((await murat.del(`${P()}/files/${fileId}/favourite`)).body).toEqual({ favourite: false });
    expect((await murat.get(`${P()}/quick-files/favourites`)).body).toEqual([]);
    expect((await murat.get(`${P()}/quick-files/other`)).status).toBe(404);
  });

  it("lists recently opened files, newest first, without files no longer visible", async () => {
    const latest = async (id: string) => (await admin.get(`${P()}/files/${id}`)).body.latest.id as string;
    const dl = async (who: ReturnType<typeof api>, id: string) => expect((await who.get(`${P()}/versions/${await latest(id)}/download`)).status).toBe(200);
    await dl(murat, fileId);
    await dl(admin, secretFileId);
    const mine = (await murat.get(`${P()}/quick-files/recent`)).body;
    expect(mine.map((f: { id: string }) => f.id)).toEqual([fileId]);
    // Admin opened the secret file again after plan.txt was opened by nobody else: it is first.
    await dl(admin, fileId);
    await new Promise((r) => setTimeout(r, 5));
    await dl(admin, secretFileId);
    const theirs = (await admin.get(`${P()}/quick-files/recent`)).body.map((f: { id: string }) => f.id);
    expect(theirs).toEqual([secretFileId, fileId]);
    // A file moved to a folder the user cannot see drops out of their list.
    await admin.patch(`${P()}/files/${fileId}`, { folderId: secretId });
    expect((await murat.get(`${P()}/quick-files/recent`)).body).toEqual([]);
    await admin.patch(`${P()}/files/${fileId}`, { folderId: wipId });
  });

  it("lists files of sent works addressed to the user's company", async () => {
    const [type] = await handle.db
      .insert(workTypes)
      .values({ projectId: pid, key: "test-trn", name: "Gönderim", category: "transmittal", numberingPattern: "TRN-{0000}", statuses: [] })
      .returning();
    const [v] = await handle.db.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
    const [me] = await handle.db.select().from(users).where(eq(users.email, "murat@q.test"));
    const mk = async (number: string, sent: boolean) => {
      const [w] = await handle.db
        .insert(works)
        .values({ projectId: pid, typeId: type!.id, number, seq: 1, title: number, status: "gonderildi", toCompanyIds: [semihCompany], createdBy: me!.id, sentAt: sent ? new Date() : null })
        .returning();
      await handle.db.insert(workLinks).values({ workId: w!.id, kind: "file_version", targetId: v!.id, role: "attachment" as never });
    };
    await mk("TRN-0001", false);
    expect((await semih.get(`${P()}/quick-files/shared`)).body).toEqual([]);
    await mk("TRN-0002", true);
    const shared = (await semih.get(`${P()}/quick-files/shared`)).body;
    expect(shared).toMatchObject([{ id: fileId, via: "TRN-0002" }]);
    // Not addressed to the sender, nor to another company.
    expect((await murat.get(`${P()}/quick-files/shared`)).body).toEqual([]);
  });

  it("makes an older version current again as a new version, audited", async () => {
    const file = (await murat.get(`${P()}/files/${fileId}`)).body;
    const v1 = file.versions.find((v: { version: number }) => v.version === 1);
    const v2 = file.versions.find((v: { version: number }) => v.version === 2);
    expect((await murat.post(`${P()}/files/${fileId}/versions/${v2.id}/promote`)).status).toBe(400);
    expect((await semih.post(`${P()}/files/${fileId}/versions/${v1.id}/promote`)).status).toBe(403);
    expect((await murat.post(`${P()}/files/${fileId}/versions/${secretFileId}/promote`)).status).toBe(404);
    const r = await murat.post(`${P()}/files/${fileId}/versions/${v1.id}/promote`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.version).toBe(3);
    const after = (await murat.get(`${P()}/files/${fileId}`)).body;
    expect(after.currentVersion).toBe(3);
    expect(after.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect(after.latest.comment).toBe("V1 yeniden güncel yapıldı");
    const dl = await app.inject({ method: "GET", url: `/api/v1${P()}/versions/${r.body.versionId}/download`, headers: { cookie: await login("murat@q.test") } });
    expect(dl.body).toBe("v1");
    const [entry] = await handle.db.select().from(auditLog).where(eq(auditLog.action, "file.version_promoted"));
    expect(entry!.details).toMatchObject({ fromVersion: 1, version: 3 });
  });
});
