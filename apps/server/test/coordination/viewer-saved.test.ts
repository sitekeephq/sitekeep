/**
 * Saved viewer views and selection sets (#207): private / project / restricted (roles, firms)
 * sharing, folder permissions on the models of a view, owner + project admin editing, audit.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, like } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const IFC = readFileSync(path.join(here, "../fixtures/sample-wall.ifc"));
const SNAPSHOT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PW = "Sifre-1234567";

let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-vsaved-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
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

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, name: string, data: Buffer | string) => {
      const form = new FormData();
      form.append("file", new Blob([data]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}
type Api = ReturnType<typeof api>;

const viewpoint = (versionIds: string[]) => ({
  camera: { position: [10, 8, 10], target: [0, 1, 0], projection: "perspective", up: [0, 1, 0], fov: 50, aspect: 1.6 },
  fileVersionIds: versionIds,
  snapshot: SNAPSHOT,
});

describe("Saved viewer views and selection sets", () => {
  // owner: makes views; teammate: in the shared role; firmmate: in the shared firm; other: plain member;
  // padmin: project admin; noaccess: member without folder access; outsider: not a member.
  let admin: Api, owner: Api, teammate: Api, firmmate: Api, other: Api, padmin: Api, noaccess: Api, outsider: Api;
  const ids: Record<string, string> = {};
  let pid: string, folderId: string, secretFolderId: string, v1: string, secretVersion: string, roleId: string, firmId: string;
  let privateView: string, projectView: string, restrictedView: string, secretView: string, setId: string;
  const P = () => `/projects/${pid}`;
  const names = (list: { name: string }[]) => list.map((x) => x.name).sort();

  it("sets up a project with a role, a firm, folders and a model", async () => {
    admin = api(await login("admin@7d.test"));
    firmId = (await admin.post("/companies", { name: "Delta Mekanik", code: "DLT" })).body.id;
    for (const key of ["owner", "teammate", "firmmate", "other", "padmin", "noaccess", "outsider"]) {
      const u = await admin.post("/users", { email: `${key}@vs.test`, name: key, password: PW, ...(key === "firmmate" ? { companyId: firmId } : {}) });
      expect(u.status, JSON.stringify(u.body)).toBe(200);
      ids[key] = u.body.id;
    }
    const p = await admin.post("/projects", { code: "VSV", name: "Kayıtlı görünümler" });
    pid = p.body.id;
    expect((await admin.post(`${P()}/companies`, { companyId: firmId })).status).toBe(200);
    for (const key of ["owner", "teammate", "firmmate", "other", "padmin", "noaccess"]) {
      const add = await admin.post(`${P()}/members`, { email: `${key}@vs.test`, ...(key === "padmin" ? { isProjectAdmin: true } : {}) });
      expect(add.status, JSON.stringify(add.body)).toBe(200);
    }
    const role = await admin.post(`${P()}/roles`, { name: "Koordinasyon ekibi" });
    expect(role.status, JSON.stringify(role.body)).toBe(200);
    roleId = role.body.id;
    expect((await admin.post(`${P()}/roles/${roleId}/members/${ids.teammate}`)).status).toBe(200);

    const root = await admin.get(`${P()}/folders/${p.body.rootFolderId}/contents`);
    folderId = (await admin.post(`${P()}/folders`, { parentId: root.body.folders[0].id, name: "Modeller" })).body.id;
    secretFolderId = (await admin.post(`${P()}/folders`, { parentId: root.body.folders[0].id, name: "Gizli" })).body.id;
    const viewers = ["owner", "teammate", "firmmate", "other", "padmin"].map((k) => ({ subjectType: "user", subjectId: ids[k], level: "view" }));
    expect((await admin.put(`${P()}/folders/${folderId}/permissions`, { entries: viewers })).status).toBe(200);
    expect(
      (await admin.put(`${P()}/folders/${secretFolderId}/permissions`, { entries: [{ subjectType: "user", subjectId: ids.owner, level: "view" }] })).status,
    ).toBe(200);
    const up = await admin.upload(`${P()}/folders/${folderId}/files`, "Mekanik.ifc", IFC);
    expect(up.status).toBe(200);
    const sec = await admin.upload(`${P()}/folders/${secretFolderId}/files`, "Gizli.ifc", IFC);
    await jobs.drain();
    v1 = (await admin.get(`${P()}/files/${up.body.results[0].fileId}`)).body.latest.id;
    secretVersion = (await admin.get(`${P()}/files/${sec.body.results[0].fileId}`)).body.latest.id;

    owner = api(await login("owner@vs.test"));
    teammate = api(await login("teammate@vs.test"));
    firmmate = api(await login("firmmate@vs.test"));
    other = api(await login("other@vs.test"));
    padmin = api(await login("padmin@vs.test"));
    noaccess = api(await login("noaccess@vs.test"));
    outsider = api(await login("outsider@vs.test"));
  });

  it("saves views with each visibility and validates the sharing targets", async () => {
    const mk = async (body: Record<string, unknown>) => owner.post(`${P()}/viewer-views`, { viewpoint: viewpoint([v1]), ...body });
    const priv = await mk({ name: "Benim görünümüm" });
    expect(priv.status, JSON.stringify(priv.body)).toBe(200);
    expect(priv.body).toMatchObject({ visibility: "private", roleIds: [], companyIds: [], versionIds: [v1], ownerName: "owner", canEdit: true });
    expect(priv.body.viewpoint.snapshot).toBeUndefined();
    privateView = priv.body.id;
    projectView = (await mk({ name: "Proje görünümü", visibility: "project" })).body.id;
    const restricted = await mk({ name: "Ekip görünümü", visibility: "restricted", roleIds: [roleId], companyIds: [firmId] });
    expect(restricted.status, JSON.stringify(restricted.body)).toBe(200);
    restrictedView = restricted.body.id;
    // A model the others cannot open: the view stays with the owner, even when shared with the project.
    secretView = (await owner.post(`${P()}/viewer-views`, { name: "Gizli model", visibility: "project", viewpoint: viewpoint([v1, secretVersion]) })).body.id;

    expect((await mk({ name: "Hedefsiz", visibility: "restricted" })).status).toBe(400);
    expect((await mk({ name: "Yabancı rol", visibility: "restricted", roleIds: [ids.other] })).status).toBe(400);
    const strangerFirm = (await admin.post("/companies", { name: "Başka Firma", code: "BSK" })).body.id;
    expect((await mk({ name: "Yabancı firma", visibility: "restricted", companyIds: [strangerFirm] })).status).toBe(400);
    expect((await mk({ name: "" })).status).toBe(400);
    // Saving a view of a model one cannot open, or outside the project.
    expect((await other.post(`${P()}/viewer-views`, { name: "x", viewpoint: viewpoint([secretVersion]) })).status).toBe(404);
    expect((await outsider.post(`${P()}/viewer-views`, { name: "x", viewpoint: viewpoint([v1]) })).status).toBe(404);
  });

  it("lists and opens views by visibility and model access", async () => {
    expect(names((await owner.get(`${P()}/viewer-views`)).body)).toEqual(["Benim görünümüm", "Ekip görünümü", "Gizli model", "Proje görünümü"]);
    expect(names((await teammate.get(`${P()}/viewer-views`)).body)).toEqual(["Ekip görünümü", "Proje görünümü"]);
    expect(names((await firmmate.get(`${P()}/viewer-views`)).body)).toEqual(["Ekip görünümü", "Proje görünümü"]);
    expect(names((await other.get(`${P()}/viewer-views`)).body)).toEqual(["Proje görünümü"]);
    // Project admins see every folder, so also the view of the hidden model; never a private one.
    expect(names((await padmin.get(`${P()}/viewer-views`)).body)).toEqual(["Ekip görünümü", "Gizli model", "Proje görünümü"]);
    expect((await noaccess.get(`${P()}/viewer-views`)).body).toEqual([]);
    expect((await outsider.get(`${P()}/viewer-views`)).status).toBe(404);

    const link = await teammate.get(`${P()}/viewer-views/${restrictedView}`);
    expect(link.status).toBe(200);
    expect(link.body.viewpoint.snapshot).toBe(SNAPSHOT);
    expect(link.body.canEdit).toBe(false);
    expect((await other.get(`${P()}/viewer-views/${restrictedView}`)).status).toBe(404);
    expect((await other.get(`${P()}/viewer-views/${privateView}`)).status).toBe(404);
    expect((await other.get(`${P()}/viewer-views/${secretView}`)).status).toBe(404);
    expect((await noaccess.get(`${P()}/viewer-views/${projectView}`)).status).toBe(404);
    expect((await outsider.get(`${P()}/viewer-views/${projectView}`)).status).toBe(404);
    expect((await other.get(`${P()}/viewer-views/not-a-uuid`)).status).toBe(404);
  });

  it("lets only the owner and project admins change or delete a view", async () => {
    expect((await other.patch(`${P()}/viewer-views/${projectView}`, { name: "Değişti" })).status).toBe(403);
    expect((await teammate.del(`${P()}/viewer-views/${restrictedView}`)).status).toBe(403);
    expect((await other.patch(`${P()}/viewer-views/${privateView}`, { name: "x" })).status).toBe(404);
    const renamed = await padmin.patch(`${P()}/viewer-views/${projectView}`, { name: "Proje görünümü (güncel)" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Proje görünümü (güncel)", visibility: "project", canEdit: true });
    // Re-sharing: restricted to the role only; the firm loses it.
    const reshared = await owner.patch(`${P()}/viewer-views/${restrictedView}`, { companyIds: [] });
    expect(reshared.body).toMatchObject({ visibility: "restricted", roleIds: [roleId], companyIds: [] });
    expect(names((await firmmate.get(`${P()}/viewer-views`)).body)).toEqual(["Proje görünümü (güncel)"]);
    expect((await owner.patch(`${P()}/viewer-views/${restrictedView}`, { roleIds: [] })).status).toBe(400);
    const toPrivate = await owner.patch(`${P()}/viewer-views/${restrictedView}`, { visibility: "private" });
    expect(toPrivate.body).toMatchObject({ visibility: "private", roleIds: [], companyIds: [] });
    expect((await padmin.del(`${P()}/viewer-views/${projectView}`)).status).toBe(200);
    expect((await owner.del(`${P()}/viewer-views/${privateView}`)).status).toBe(200);
    expect(names((await owner.get(`${P()}/viewer-views`)).body)).toEqual(["Ekip görünümü", "Gizli model"]);
  });

  it("keeps selection sets with the same sharing", async () => {
    const created = await owner.post(`${P()}/viewer-selection-sets`, {
      name: "Kanallar",
      guids: ["3vB2YO$MX4xv5uCqZZG05x", "3vB2YO$MX4xv5uCqZZG05x", "1pPHnf7cXCpPsNEnQf8_6B"],
      versionIds: [v1, secretVersion],
      visibility: "restricted",
      roleIds: [roleId],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.guids).toHaveLength(2);
    setId = created.body.id;
    const mine = await owner.post(`${P()}/viewer-selection-sets`, { name: "Özel küme", guids: ["1pPHnf7cXCpPsNEnQf8_6B"] });
    expect(mine.body.visibility).toBe("private");
    expect((await owner.post(`${P()}/viewer-selection-sets`, { name: "Boş", guids: [] })).status).toBe(400);

    expect(names((await teammate.get(`${P()}/viewer-selection-sets`)).body)).toEqual(["Kanallar"]);
    expect((await other.get(`${P()}/viewer-selection-sets`)).body).toEqual([]);
    expect(names((await padmin.get(`${P()}/viewer-selection-sets`)).body)).toEqual(["Kanallar"]);
    expect((await outsider.get(`${P()}/viewer-selection-sets`)).status).toBe(404);

    expect((await teammate.del(`${P()}/viewer-selection-sets/${setId}`)).status).toBe(403);
    expect((await other.del(`${P()}/viewer-selection-sets/${setId}`)).status).toBe(404);
    expect((await owner.patch(`${P()}/viewer-selection-sets/${setId}`, { visibility: "project" })).body.visibility).toBe("project");
    expect(names((await other.get(`${P()}/viewer-selection-sets`)).body)).toEqual(["Kanallar"]);
    expect((await padmin.del(`${P()}/viewer-selection-sets/${setId}`)).status).toBe(200);
  });

  it("audits every change", async () => {
    const rows = await handle.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.projectId, pid), like(auditLog.action, "viewer_%")));
    const actions = rows.map((r) => r.action);
    for (const a of [
      "viewer_view.created",
      "viewer_view.updated",
      "viewer_view.deleted",
      "viewer_selection_set.created",
      "viewer_selection_set.updated",
      "viewer_selection_set.deleted",
    ])
      expect(actions).toContain(a);
  });
});
