/**
 * #213: a folder's naming mode (inherit | none | standard). "none" cuts the inherited standard and
 * the container standard for the folder and the subfolders that inherit; a subfolder can set its
 * own standard again. Folders without the mode behave as before.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, files, folders, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { FolderTree, namingModeOf } from "../../src/core/security/access.js";
import { namingUpdate } from "../../src/modules/documents/folders.js";
import { exportProjectTemplate } from "../../src/projects/template-export.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-nm-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  const jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values({ email: "admin@nm.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    upload: async (url: string, name: string, data = "%PDF-1.4 x") => {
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

const STANDARD = {
  name: "NTY",
  delimiter: "-",
  fields: [
    { name: "Proje", type: "list", values: [{ code: "NTY" }] },
    { name: "Disiplin", type: "list", values: [{ code: "ARC" }, { code: "STR" }] },
    { name: "Numara", type: "number", digits: 4 },
  ],
};

describe("naming mode helpers", () => {
  it("reads older rows that set only the standard id as 'standard'", () => {
    expect(namingModeOf({ namingMode: "inherit", namingStandardId: "x" })).toBe("standard");
    expect(namingModeOf({ namingMode: "inherit", namingStandardId: null })).toBe("inherit");
    expect(namingModeOf({ namingMode: "none", namingStandardId: null })).toBe("none");
  });

  it("maps a PATCH to columns (old clients send only namingStandardId)", () => {
    const plain = { namingMode: "inherit" as const, namingStandardId: null };
    expect(namingUpdate(plain, undefined, undefined)).toEqual({});
    expect(namingUpdate(plain, undefined, "s1")).toEqual({ namingMode: "standard", namingStandardId: "s1" });
    expect(namingUpdate({ namingMode: "standard", namingStandardId: "s1" }, undefined, null)).toEqual({ namingMode: "inherit", namingStandardId: null });
    expect(namingUpdate({ namingMode: "none", namingStandardId: null }, undefined, null)).toEqual({ namingMode: "none", namingStandardId: null });
    expect(namingUpdate({ namingMode: "standard", namingStandardId: "s1" }, "none", undefined)).toEqual({ namingMode: "none", namingStandardId: null });
    expect(namingUpdate({ namingMode: "standard", namingStandardId: "s1" }, "standard", undefined)).toEqual({ namingMode: "standard", namingStandardId: "s1" });
    expect(() => namingUpdate(plain, "standard", undefined)).toThrow();
    expect(() => namingUpdate(plain, "none", "s1")).toThrow();
  });
});

describe("folder naming mode (#213)", () => {
  let admin: ReturnType<typeof api>;
  let pid: string;
  let root: string;
  let shared: string;
  let general: string;
  let deep: string;
  let reEnabled: string;
  let stdId: string;
  const P = () => `/projects/${pid}`;

  it("sets up a standard on a parent folder: subfolders inherit it (unchanged behaviour)", async () => {
    admin = api(await login("admin@nm.test"));
    const p = await admin.post("/projects", { code: "NTY", name: "Natoyolu" });
    pid = p.body.id;
    root = p.body.rootFolderId;
    stdId = (await admin.post(`${P()}/naming-standards`, STANDARD)).body.id;
    shared = (await admin.post(`${P()}/folders`, { parentId: root, name: "Shared for Review" })).body.id;
    general = (await admin.post(`${P()}/folders`, { parentId: shared, name: "00_GNL" })).body.id;
    deep = (await admin.post(`${P()}/folders`, { parentId: general, name: "Alt" })).body.id;
    reEnabled = (await admin.post(`${P()}/folders`, { parentId: general, name: "Yeniden" })).body.id;
    const set = await admin.patch(`${P()}/folders/${shared}`, { namingStandardId: stdId });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.namingMode).toBe("standard");
    expect((await admin.get(`${P()}/folders/${general}`)).body.namingMode).toBe("inherit");
    const r = await admin.upload(`${P()}/folders/${general}/files`, "serbest-ad.pdf");
    expect(r.body.results[0].ok, JSON.stringify(r.body)).toBe(false);
    const ok = await admin.post(`${P()}/naming/validate`, { folderId: deep, names: ["NTY-ARC-0001.pdf", "serbest.pdf"] });
    expect(ok.body.standard).toBe("NTY");
    expect(ok.body.results.map((x: { ok: boolean }) => x.ok)).toEqual([true, false]);
  });

  it("'none' cuts the inherited standard for the folder and its inheriting subfolders", async () => {
    const r = await admin.patch(`${P()}/folders/${general}`, { namingMode: "none" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ namingMode: "none", namingStandardId: null });
    for (const folderId of [general, deep]) {
      const v = await admin.post(`${P()}/naming/validate`, { folderId, names: ["A3T serbest.pdf"] });
      expect(v.body.standard).toBeNull();
      expect(v.body.results[0].ok).toBe(true);
    }
    const up = await admin.upload(`${P()}/folders/${deep}/files`, "A3T serbest.pdf");
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.results[0].ok).toBe(true);
    // The parent keeps its standard.
    const parent = await admin.post(`${P()}/naming/validate`, { folderId: shared, names: ["serbest.pdf"] });
    expect(parent.body.standard).toBe("NTY");
    const [entry] = await handle.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "folder.naming_changed"), eq(auditLog.targetId, general)));
    expect(entry!.details).toMatchObject({ from: { mode: "inherit" }, to: { mode: "none" } });
  });

  it("a subfolder below 'none' can set its own standard again", async () => {
    expect((await admin.patch(`${P()}/folders/${reEnabled}`, { namingMode: "standard", namingStandardId: stdId })).status).toBe(200);
    const v = await admin.post(`${P()}/naming/validate`, { folderId: reEnabled, names: ["serbest.pdf", "NTY-STR-0002.pdf"] });
    expect(v.body.standard).toBe("NTY");
    expect(v.body.results.map((x: { ok: boolean }) => x.ok)).toEqual([false, true]);
    const below = (await admin.post(`${P()}/folders`, { parentId: reEnabled, name: "Alt2" })).body.id;
    expect((await admin.post(`${P()}/naming/validate`, { folderId: below, names: ["serbest.pdf"] })).body.standard).toBe("NTY");
  });

  it("'none' also skips the container standard fallback (document codes)", async () => {
    expect((await admin.put(`${P()}/cde/settings`, { containerStandardId: stdId })).status).toBe(200);
    const other = (await admin.post(`${P()}/folders`, { parentId: root, name: "Diğer" })).body.id;
    const tree = await FolderTree.load(handle.db, pid);
    expect(tree.effectiveNamingStandardId(other, stdId)).toBe(stdId);
    expect(tree.effectiveNamingStandardId(deep, stdId)).toBeNull();
    expect(tree.effectiveNamingStandardId(reEnabled, stdId)).toBe(stdId);
    // A file named like a code gets a document code under the container standard, none below "none".
    expect((await admin.upload(`${P()}/folders/${other}/files`, "NTY-ARC-0007.pdf")).status).toBe(200);
    expect((await admin.upload(`${P()}/folders/${deep}/files`, "NTY-ARC-0008.pdf")).status).toBe(200);
    const [coded] = await handle.db.select().from(files).where(and(eq(files.folderId, other), eq(files.name, "NTY-ARC-0007.pdf")));
    const [uncoded] = await handle.db.select().from(files).where(and(eq(files.folderId, deep), eq(files.name, "NTY-ARC-0008.pdf")));
    expect(coded!.documentCode).toBe("NTY-ARC-0007");
    expect(uncoded!.documentCode).toBeNull();
  });

  it("refuses a mode that contradicts the standard, and 'inherit' brings the parent's standard back", async () => {
    expect((await admin.patch(`${P()}/folders/${general}`, { namingMode: "none", namingStandardId: stdId })).status).toBe(400);
    expect((await admin.patch(`${P()}/folders/${deep}`, { namingMode: "standard" })).status).toBe(400);
    const back = await admin.patch(`${P()}/folders/${general}`, { namingMode: "inherit" });
    expect(back.body.namingMode).toBe("inherit");
    expect((await admin.post(`${P()}/naming/validate`, { folderId: deep, names: ["serbest.pdf"] })).body.standard).toBe("NTY");
  });

  it("an old client unbinding with namingStandardId: null keeps a 'none' folder 'none'", async () => {
    await admin.patch(`${P()}/folders/${general}`, { namingMode: "none" });
    const r = await admin.patch(`${P()}/folders/${general}`, { namingStandardId: null });
    expect(r.body.namingMode).toBe("none");
  });

  it("carries 'none' into a project template (noNaming) export", async () => {
    const tpl = await exportProjectTemplate(handle.db, pid);
    const find = (list: unknown[] | undefined, name: string): Record<string, unknown> | undefined => {
      for (const f of list ?? []) {
        if (typeof f !== "object" || f === null) continue;
        const folder = f as { name: string; children?: unknown[] };
        if (folder.name === name) return folder as Record<string, unknown>;
        const hit = find(folder.children, name);
        if (hit) return hit;
      }
      return undefined;
    };
    expect(find(tpl.folders as unknown[], "00_GNL")).toMatchObject({ noNaming: true });
    expect(find(tpl.folders as unknown[], "Shared for Review")).toMatchObject({ naming: "NTY" });
  });

  it("migration default: existing rows are 'inherit', or 'standard' where a standard is set", async () => {
    const rows = await handle.db.select().from(folders).where(eq(folders.projectId, pid));
    for (const f of rows) if (f.namingStandardId) expect(f.namingMode).toBe("standard");
  });
});
