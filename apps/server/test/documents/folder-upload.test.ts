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

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-folderupload-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  for (const [email, isAdmin] of [["admin@fu.test", true], ["uploader@fu.test", false]] as const)
    await handle.db.insert(users).values({ email, name: email.split("@")[0]!, passwordHash: await hashPassword(PW), isAdmin });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
const call = async (cookie: string, method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
};

describe("folder upload: ensure-path and the pre-upload preview", () => {
  let admin: string;
  let uploader: string;
  let pid: string;
  let target: string;
  const P = () => `/projects/${pid}`;

  it("sets up a project, a naming standard and a required attribute on the target folder", async () => {
    admin = await login("admin@fu.test");
    uploader = await login("uploader@fu.test");
    const p = await call(admin, "POST", "/projects", { code: "FU", name: "Folder upload" });
    pid = p.body.id;
    const wip = (await call(admin, "GET", `${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0];
    target = (await call(admin, "POST", `${P()}/folders`, { parentId: wip.id, name: "Hedef" })).body.id;
    const std = await call(admin, "POST", `${P()}/naming-standards`, {
      name: "Basit",
      delimiter: "-",
      fields: [
        { name: "Tip", type: "list", values: [{ code: "PL" }, { code: "RP" }] },
        { name: "No", type: "number", digits: 3 },
      ],
    });
    expect(std.status, JSON.stringify(std.body)).toBe(200);
    expect((await call(admin, "PATCH", `${P()}/folders/${target}`, { namingStandardId: std.body.id })).status).toBe(200);
    const def = await call(admin, "POST", `${P()}/attribute-definitions`, { name: "Disiplin", type: "text", required: true });
    await call(admin, "POST", `${P()}/folders/${target}/attribute-bindings/${def.body.id}`);
    await call(admin, "POST", `${P()}/members`, { email: "uploader@fu.test" });
    // The uploader may upload into Hedef but not manage it.
    const me = (await call(admin, "GET", "/users")).body.find((u: { email: string }) => u.email === "uploader@fu.test");
    await call(admin, "PUT", `${P()}/folders/${target}/permissions`, { entries: [{ subjectType: "user", subjectId: me.id, level: "edit" }] });
  });

  it("creates the missing folders once, reuses existing ones and cleans odd characters", async () => {
    const res = await call(admin, "POST", `${P()}/folders/${target}/ensure-path`, {
      paths: [["Proje", "Mimari"], ["Proje", "Statik"], ["proje", "mimari"], ["Yanlış:Ad?"], []],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.created).toBe(4); // Proje, Mimari, Statik, Yanlış_Ad_
    const ids = res.body.folders.map((f: { id: string }) => f.id);
    expect(ids[0]).toBe(ids[2]); // case-insensitive reuse
    expect(ids[0]).not.toBe(ids[1]);
    expect(res.body.folders[3].path).toEqual(["Yanlış_Ad_"]);
    expect(ids[4]).toBe(target); // an empty path is the target itself
    const again = await call(admin, "POST", `${P()}/folders/${target}/ensure-path`, { paths: [["Proje", "Mimari"]] });
    expect(again.body.created).toBe(0);
    expect(again.body.folders[0].id).toBe(ids[0]);
    const contents = await call(admin, "GET", `${P()}/folders/${target}/contents`);
    expect(contents.body.folders.map((f: { name: string }) => f.name).sort()).toEqual(["Proje", "Yanlış_Ad_"]);
  });

  it("lets an uploader use existing folders but not create new ones", async () => {
    const reuse = await call(uploader, "POST", `${P()}/folders/${target}/ensure-path`, { paths: [["Proje", "Mimari"]] });
    expect(reuse.status).toBe(200);
    expect(reuse.body.created).toBe(0);
    const create = await call(uploader, "POST", `${P()}/folders/${target}/ensure-path`, { paths: [["Yeni klasör"]] });
    expect(create.status).toBe(403);
    // Nobody creates folders in a folder they cannot upload to.
    const outside = await call(uploader, "POST", `${P()}/folders/${(await call(admin, "GET", `${P()}/folders/${target}`)).body.parentId}/ensure-path`, { paths: [["X"]] });
    expect(outside.status).toBeGreaterThanOrEqual(403);
  });

  it("previews the naming check, the next version, required attributes and new folders per file", async () => {
    // An existing document in Proje/Mimari to become version 2.
    const mimari = (await call(admin, "POST", `${P()}/folders/${target}/ensure-path`, { paths: [["Proje", "Mimari"]] })).body.folders[0].id;
    const form = new FormData();
    form.append("attributes", JSON.stringify({ Disiplin: "Mimari" }));
    form.append("file", new Blob(["v1"]), "PL-001.txt");
    const req = new Request("http://x", { method: "POST", body: form });
    const up = await app.inject({
      method: "POST",
      url: `/api/v1${P()}/folders/${mimari}/files`,
      headers: { cookie: admin, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(up.statusCode, up.body).toBe(200);

    const res = await call(admin, "POST", `${P()}/folders/${target}/upload-preview`, {
      items: [
        { dir: ["Proje", "Mimari"], name: "PL-001.txt" }, // exists: V2, attribute already on the file
        { dir: ["Proje", "Mimari"], name: "PL-002.txt" }, // new file in an existing folder
        { dir: ["Proje", "Mimari"], name: "kötü ad.txt" }, // fails the naming standard
        { dir: ["Yeni", "Alt"], name: "RP-010.txt" }, // new folders: standard still applies, nothing exists
        { dir: [], name: "PL-003.txt" },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.standards).toEqual(["Basit"]);
    const [v2, fresh, bad, nested, flat] = res.body.results;
    expect(v2).toMatchObject({ nextVersion: 2, newFolder: false, nameErrors: [], missingRequired: [], requiredAttributes: ["Disiplin"] });
    expect(fresh).toMatchObject({ nextVersion: null, newFolder: false, nameErrors: [], missingRequired: ["Disiplin"] });
    expect(bad.nameErrors.length).toBeGreaterThan(0);
    expect(nested).toMatchObject({ nextVersion: null, newFolder: true, nameErrors: [], missingRequired: ["Disiplin"] });
    expect(flat).toMatchObject({ nextVersion: null, newFolder: false, nameErrors: [] });
    // The preview creates nothing.
    const contents = await call(admin, "GET", `${P()}/folders/${target}/contents`);
    expect(contents.body.folders.map((f: { name: string }) => f.name)).not.toContain("Yeni");
  });

  it("refuses a preview or a path for a folder the person cannot upload to, and absurd sizes", async () => {
    const guestless = await call(uploader, "POST", `${P()}/folders/${(await call(admin, "GET", `${P()}/folders/${target}`)).body.parentId}/upload-preview`, { items: [{ dir: [], name: "a.txt" }] });
    expect(guestless.status).toBeGreaterThanOrEqual(403);
    const deep = await call(admin, "POST", `${P()}/folders/${target}/ensure-path`, { paths: [Array.from({ length: 25 }, (_, i) => `d${i}`)] });
    expect(deep.status).toBe(400);
  });
});
