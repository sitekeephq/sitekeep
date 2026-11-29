/**
 * Search by naming standard fields (issue #191 B7): fields read from the names at upload, rename and
 * move, the backfill job for existing files, the reset when a standard changes, the filter with
 * permission scoping, the panel's field list and the MCP tool.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { cdeToolDefinitions } from "@sitekeep/cde-tools";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { files, jobs, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { NAME_FIELDS_JOB, runNameFieldsIndex } from "../../src/modules/documents/name-fields.js";

let handle: DbHandle;
let app: FastifyInstance;
let queue: JobQueue;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-namefields-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  queue = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs: queue });
  await handle.db.insert(users).values({ email: "admin@nf.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    cookie,
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    upload: async (url: string, name: string) => {
      const form = new FormData();
      form.append("file", new Blob([name]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return res.json();
    },
  };
}

const STANDARD = {
  name: "Proje kodlaması",
  delimiter: "-",
  fields: [
    { name: "Proje", type: "list", values: [{ code: "S02", description: "Natoyolu" }] },
    {
      name: "Disiplin",
      type: "list",
      values: [
        { code: "01", description: "Kaba İnşaat" },
        { code: "02", description: "İnce İşler" },
      ],
    },
    { name: "Aşama", type: "list", values: [{ code: "K", description: "Kesin Proje" }, { code: "U", description: "Uygulama" }] },
    { name: "Sıra", type: "number", digits: 3 },
  ],
};

describe("Search by naming standard fields", () => {
  let admin: ReturnType<typeof api>, murat: ReturnType<typeof api>;
  let pid = "";
  let open = "", closed = "", standardId = "";
  const P = () => `/projects/${pid}`;
  const names = async (who: ReturnType<typeof api>, qs: string) => {
    const r = await who.get(`${P()}/search?${qs}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body.results as { name: string }[]).map((x) => x.name).sort();
  };
  const fieldsOf = async (name: string) => (await handle.db.select({ f: files.nameFields }).from(files).where(eq(files.name, name)))[0]?.f;

  it("reads the fields from the names at upload (folder standard)", async () => {
    admin = api(await login("admin@nf.test"));
    await admin.post("/users", { email: "murat@nf.test", name: "Murat", password: PW });
    const p = await admin.post("/projects", { code: "NF", name: "Kodlama" });
    pid = p.body.id;
    expect((await admin.post(`${P()}/members`, { email: "murat@nf.test" })).status).toBe(200);
    const muratId = (await admin.get(`${P()}/members`)).body.find((m: { email?: string; name: string }) => m.name === "Murat").userId;
    standardId = (await admin.post(`${P()}/naming-standards`, STANDARD)).body.id;
    expect(standardId).toBeTruthy();
    open = (await admin.post(`${P()}/folders`, { parentId: p.body.rootFolderId, name: "Açık" })).body.id;
    closed = (await admin.post(`${P()}/folders`, { parentId: p.body.rootFolderId, name: "Kapalı" })).body.id;
    for (const f of [open, closed]) expect((await admin.patch(`${P()}/folders/${f}`, { namingStandardId: standardId })).status).toBe(200);
    await admin.put(`${P()}/folders/${open}/permissions`, { entries: [{ subjectType: "user", subjectId: muratId, level: "view" }] });
    // Folder PATCH cleared nothing yet (no files); uploads write the fields at once.
    for (const n of ["S02-01-K-001.pdf", "S02-01-U-002.pdf", "S02-02-K-003.pdf"]) expect((await admin.upload(`${P()}/folders/${open}/files`, n)).results[0].fileId).toBeTruthy();
    expect((await admin.upload(`${P()}/folders/${closed}/files`, "S02-01-K-009.pdf")).results[0].fileId).toBeTruthy();
    expect(await fieldsOf("S02-01-K-001.pdf")).toEqual({ Proje: "S02", Disiplin: "01", Aşama: "K", Sıra: "001" });
    murat = api(await login("murat@nf.test"));
  });

  it("filters by fields: codes of a field ORed, fields ANDed", async () => {
    const q = (codes: Record<string, string[]>) =>
      Object.entries(codes)
        .map(([k, v]) => `${encodeURIComponent(`code.${k}`)}=${encodeURIComponent(v.join(","))}`)
        .join("&");
    expect(await names(admin, q({ Disiplin: ["01"], Aşama: ["K"] }))).toEqual(["S02-01-K-001.pdf", "S02-01-K-009.pdf"]);
    expect(await names(admin, q({ Disiplin: ["01", "02"], Aşama: ["K"] }))).toEqual(["S02-01-K-001.pdf", "S02-01-K-009.pdf", "S02-02-K-003.pdf"]);
    expect(await names(admin, q({ Aşama: ["U"] }))).toEqual(["S02-01-U-002.pdf"]);
    // Permission scoping: Murat does not see the closed folder's file.
    expect(await names(murat, q({ Disiplin: ["01"], Aşama: ["K"] }))).toEqual(["S02-01-K-001.pdf"]);
    // With a text query too.
    expect(await names(admin, `q=009&${q({ Disiplin: ["01"] })}`)).toEqual(["S02-01-K-009.pdf"]);
  });

  it("lists the fields with their code list labels; free values only from visible files", async () => {
    const r = await murat.get(`${P()}/search/name-fields`);
    expect(r.status).toBe(200);
    const byName = Object.fromEntries((r.body.fields as { name: string }[]).map((f) => [f.name, f]));
    expect(byName.Disiplin).toEqual({ name: "Disiplin", type: "list", values: [{ code: "01", label: "Kaba İnşaat" }, { code: "02", label: "İnce İşler" }] });
    expect((byName["Sıra"] as { values: { code: string }[] }).values.map((v) => v.code)).toEqual(["001", "002", "003"]);
    expect(r.body.pending).toBe(0);
  });

  it("reads the name again after a rename and a move", async () => {
    const [f] = await handle.db.select().from(files).where(eq(files.name, "S02-01-U-002.pdf"));
    expect((await admin.patch(`${P()}/files/${f!.id}`, { name: "S02-02-U-002.pdf" })).status).toBe(200);
    expect(await fieldsOf("S02-02-U-002.pdf")).toEqual({ Proje: "S02", Disiplin: "02", Aşama: "U", Sıra: "002" });
    // A rename that does not write the fields (any other path) clears them for the job.
    await handle.db.update(files).set({ name: "S02-01-U-002.pdf" }).where(eq(files.id, f!.id));
    expect(await fieldsOf("S02-01-U-002.pdf")).toBeNull();
    expect((await runNameFieldsIndex(handle.db, { projectId: pid })).files).toBe(1);
    expect(await fieldsOf("S02-01-U-002.pdf")).toEqual({ Proje: "S02", Disiplin: "01", Aşama: "U", Sıra: "002" });
  });

  it("backfills existing files in the bulk lane and again after a standard change (idempotent)", async () => {
    await handle.db.update(files).set({ nameFields: null }).where(eq(files.projectId, pid));
    expect((await admin.get(`${P()}/search/name-fields`)).body.pending).toBe(4);
    expect(await names(admin, `${encodeURIComponent("code.Disiplin")}=01`)).toEqual([]);
    await handle.db.insert(jobs).values({ kind: NAME_FIELDS_JOB, payload: {} });
    await queue.drain();
    expect(await names(admin, `${encodeURIComponent("code.Disiplin")}=01`)).toEqual(["S02-01-K-001.pdf", "S02-01-K-009.pdf", "S02-01-U-002.pdf"]);
    expect((await runNameFieldsIndex(handle.db, { projectId: pid })).files).toBe(0);

    // The standard changes: Disiplin 01 is now "Yapı"; every name is read again by a queued job.
    const changed = { ...STANDARD, fields: STANDARD.fields.map((f) => (f.name === "Disiplin" ? { ...f, values: [{ code: "01", description: "Yapı" }, { code: "02", description: "İnce İşler" }] } : f)) };
    expect((await admin.put(`${P()}/naming-standards/${standardId}`, changed)).status).toBe(200);
    expect(await fieldsOf("S02-01-K-001.pdf")).toBeNull();
    const queued = await handle.db.select().from(jobs).where(eq(jobs.kind, NAME_FIELDS_JOB));
    expect(queued.filter((j) => j.status === "queued")).toHaveLength(1);
    await queue.drain();
    expect(await fieldsOf("S02-01-K-001.pdf")).toEqual({ Proje: "S02", Disiplin: "01", Aşama: "K", Sıra: "001" });
    const labels = (await admin.get(`${P()}/search/name-fields`)).body.fields.find((f: { name: string }) => f.name === "Disiplin");
    expect(labels.values[0]).toEqual({ code: "01", label: "Yapı" });
  });

  it("names that follow no standard have no fields", async () => {
    await admin.patch(`${P()}/folders/${closed}`, { namingStandardId: null });
    await queue.drain();
    expect(await fieldsOf("S02-01-K-009.pdf")).toEqual({});
  });

  it("filters by fields in the cde_documents_search tool (MCP), under the caller's permissions", async () => {
    const call = async (method: string, url: string) => {
      const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie: murat.cookie } });
      if (res.statusCode >= 400) throw new Error(res.body);
      return res.json();
    };
    const tool = cdeToolDefinitions(call as never).find((x) => x.name === "cde_documents_search")!;
    const out = (await tool.run({ projectId: pid, codes: { Disiplin: ["01"], Aşama: ["K", "U"] }, content: true, limit: 25, offset: 0 })) as {
      results: { name: string }[];
    };
    expect(out.results.map((r) => r.name).sort()).toEqual(["S02-01-K-001.pdf", "S02-01-U-002.pdf"]);
  });
});
