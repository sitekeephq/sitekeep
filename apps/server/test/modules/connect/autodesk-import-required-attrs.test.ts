/**
 * Connect 0.16.0, issues #23 and #24 (SNPKSB, live): ACC → SiteKeep folder scans into folders with a naming standard
 * and required attributes. The files used to be refused for the missing "Revision" and "Pafta Dokuman Adı" on every
 * scan, forever (36,857 failed rows, the list showing fresh "queued" ones). Now: what the source tells is filled in,
 * what stays open is reported and the file comes in, a failed version is not queued again by a scan, a name the
 * standard refuses is one failed row; and turning the document mirror on keeps the record kinds that go to ACC.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { encryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { files, jobs as jobsTable, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { autodeskConnections, autodeskFileImports, autodeskFolderMappings } from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { scanMappings } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/push-files.js";

const API = "https://developer.api.autodesk.com";
const S3 = "https://cdn.s3.test";
const HUB = "b.hub-1";
const PROJECT = "b.acc-1";
const FOLDER = "urn:adsk.wipprod:fs.folder:co.standard";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The fake ACC folder: items by name, each at a version number; downloads can be refused. */
const acc = { items: new Map<string, { name: string; version: number }>(), s3Status: 200 };
const itemId = (key: string) => `urn:adsk.wipprod:dm.lineage:${key}`;
const versionId = (key: string, n: number) => `urn:adsk.wipprod:fs.file:vf.${key}?version=${n}`;
const storageOf = (key: string, n: number) => `urn:adsk.objects:os.object:wip.dm.prod/${key}-${n}.bin`;
const versionJson = (key: string, name: string, n: number) => ({
  type: "versions",
  id: versionId(key, n),
  attributes: { name, displayName: name, versionNumber: n, storageSize: 9, fileType: "dwg" },
  relationships: { item: { data: { type: "items", id: itemId(key) } }, storage: { data: { type: "objects", id: storageOf(key, n) } } },
});

function fakeAutodesk(input: string | URL | Request): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const p = decodeURIComponent(url.pathname);
  if (url.origin === S3) return acc.s3Status === 200 ? new Response("icerik") : new Response("denied", { status: acc.s3Status });
  if (p === "/project/v1/hubs") return json({ data: [{ id: HUB }] });
  if (p === `/project/v1/hubs/${HUB}/projects/${PROJECT}`) return json({ data: { id: PROJECT } });
  if (p === `/data/v1/projects/${PROJECT}/folders/${FOLDER}/contents`) {
    const entries = [...acc.items];
    return json({
      data: entries.map(([k, i]) => ({ type: "items", id: itemId(k), attributes: { displayName: i.name }, relationships: { tip: { data: { type: "versions", id: versionId(k, i.version) } } } })),
      included: entries.map(([k, i]) => versionJson(k, i.name, i.version)),
    });
  }
  const v = /^\/data\/v1\/projects\/b\.acc-1\/versions\/urn:adsk\.wipprod:fs\.file:vf\.([^?]+)\?version=(\d+)$/.exec(p + url.search);
  if (v) return json({ data: versionJson(v[1]!, acc.items.get(v[1]!)!.name, Number(v[2])) });
  const s = /^\/oss\/v2\/buckets\/wip\.dm\.prod\/objects\/.+\/signeds3download$/.exec(p);
  if (s) return json({ status: "complete", url: `${S3}/obj`, size: 9 });
  return json({ message: `unexpected ${p}` }, 500);
}

describe("ACC folder scan into a folder with a naming standard and required attributes (#24) and record kinds (#23)", () => {
  const key = Buffer.alloc(32, 7);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let storage: LocalStorage;
  let dataDir: string;
  let cookie: string;
  let pid: string;
  let folderId: string;
  let cid: string;
  let adminId: string;

  const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload ? { payload: payload as object } : {}) });
  const scan = () => scanMappings({ db: handle.db, jobs, storage, secretKey: key } as never, cid);
  const imports = () => handle.db.select().from(autodeskFileImports).where(eq(autodeskFileImports.connectionId, cid));
  const named = async (name: string) => (await imports()).filter((r) => r.name === name);

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-required-"));
    handle = await openDb("memory://");
    storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({ db: handle.db, storage, jobs, secretKey: key });
    await handle.db.insert(users).values({ email: "admin@req.test", name: "Admin", passwordHash: await hashPassword("Sifre-1234567"), isAdmin: true });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@req.test", password: "Sifre-1234567" } });
    cookie = `cde_session=${login.cookies.find((c) => c.name === "cde_session")!.value}`;
    const p = await call("POST", "/projects", { code: "REQ", name: "Zorunlu öznitelik", template: "empty" });
    pid = p.json().id;
    folderId = (await call("POST", `/projects/${pid}/folders`, { parentId: p.json().rootFolderId, name: "04_ARCHIVE" })).json().id;
    // SNPKSB's shape: a naming standard (project, revision number) and required attributes on the folder.
    const std = await call("POST", `/projects/${pid}/naming-standards`, {
      name: "Standart",
      delimiter: "_",
      fields: [
        { name: "Proje", type: "list", values: [{ code: "SNPKSB" }] },
        { name: "Revizyon No", type: "number", digits: 2 },
      ],
    });
    expect(std.statusCode, std.body).toBe(200);
    expect((await call("PATCH", `/projects/${pid}/folders/${folderId}`, { namingStandardId: std.json().id })).statusCode).toBe(200);
    for (const name of ["Revision", "Pafta Dokuman Adi", "Onay Sorumlusu"]) {
      const def = await call("POST", `/projects/${pid}/attribute-definitions`, { name, type: "text", required: true });
      expect(def.statusCode, def.body).toBe(200);
      await call("POST", `/projects/${pid}/folders/${folderId}/attribute-bindings/${def.json().id}`);
    }
    const [admin] = await handle.db.select().from(users).where(eq(users.email, "admin@req.test"));
    adminId = admin!.id;
    const [connection] = await handle.db
      .insert(autodeskConnections)
      .values({
        projectId: pid,
        clientId: "client",
        externalProjectId: "acc-1",
        externalHubId: HUB,
        accessTokenEnc: encryptSecret(key, "access"),
        refreshTokenEnc: encryptSecret(key, "refresh"),
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        status: "ready",
        createdBy: adminId,
      })
      .returning();
    cid = connection!.id;
    await handle.db.insert(autodeskFolderMappings).values({ connectionId: cid, projectId: pid, folderId, externalFolderId: FOLDER, externalFolderPath: "Project Files/04_ARCHIVE", direction: "in", createdBy: adminId });
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => fakeAutodesk(input as string));
    acc.s3Status = 200;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("imports the file with the attributes it can derive and says which one stayed open", async () => {
    acc.items.set("a", { name: "SNPKSB_02.dwg", version: 3 });
    const r = await scan();
    expect(r).toMatchObject({ queuedIn: 1 });
    await jobs.drain();
    const [row] = await named("SNPKSB_02.dwg");
    // Not "failed": it came in, with a warning for what could not be filled.
    expect(row).toMatchObject({ status: "done", action: "new" });
    expect(row!.error).toContain("Onay Sorumlusu");
    expect(row!.error).not.toContain("Revision");
    const [file] = await handle.db.select().from(files).where(and(eq(files.projectId, pid), eq(files.name, "SNPKSB_02.dwg")));
    // Revision from the naming standard's field of the file name, the title from the ACC item.
    expect(file!.attributes).toMatchObject({ Revision: "02", "Pafta Dokuman Adi": "SNPKSB_02" });
    expect(file!.attributes).not.toHaveProperty("Onay Sorumlusu");
  });

  it("records a name the standard refuses once, and never queues it again", async () => {
    acc.items.set("b", { name: "yanlis ad.dwg", version: 1 });
    await scan();
    await jobs.drain();
    const first = await named("yanlis ad.dwg");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ status: "failed" });
    expect(first[0]!.error).toBeTruthy();
    for (let i = 0; i < 3; i++) {
      await scan();
      await jobs.drain();
    }
    expect(await named("yanlis ad.dwg")).toHaveLength(1);
  });

  it("a failed version stays one failed row across scans; a new ACC version or an explicit retry tries again", async () => {
    acc.items.set("c", { name: "SNPKSB_05.dwg", version: 1 });
    acc.s3Status = 403;
    await scan();
    await jobs.drain();
    expect(await named("SNPKSB_05.dwg")).toMatchObject([{ status: "failed" }]);
    // The endless loop: every scan used to add a queued row for it again.
    acc.s3Status = 200;
    for (let i = 0; i < 3; i++) {
      expect(await scan()).toMatchObject({ queuedIn: 0 });
      await jobs.drain();
    }
    const rows = await named("SNPKSB_05.dwg");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "failed" });
    expect(rows[0]!.error).toContain("403");
    // No row is left "queued" without a job or an error.
    expect((await imports()).filter((r) => r.status === "queued")).toEqual([]);
    // ACC has a newer version: that one is tried.
    acc.items.set("c", { name: "SNPKSB_05.dwg", version: 2 });
    expect(await scan()).toMatchObject({ queuedIn: 1 });
    await jobs.drain();
    expect((await named("SNPKSB_05.dwg")).map((r) => r.status).sort()).toEqual(["done", "failed"]);
  });

  it("an explicit retry (Autodesk'ten Getir) tries a failed version again", async () => {
    acc.items.set("d", { name: "SNPKSB_06.dwg", version: 1 });
    acc.s3Status = 403;
    await scan();
    await jobs.drain();
    expect(await named("SNPKSB_06.dwg")).toMatchObject([{ status: "failed" }]);
    acc.s3Status = 200;
    const res = await call("POST", `/projects/${pid}/integrations/autodesk/${cid}/imports`, {
      targetFolderId: folderId,
      files: [{ itemId: itemId("d"), versionId: versionId("d", 1), versionNumber: 1, name: "SNPKSB_06.dwg", path: "Project Files/04_ARCHIVE", size: 9 }],
    });
    expect(res.json()).toMatchObject({ queued: 1 });
    await jobs.drain();
    expect((await named("SNPKSB_06.dwg")).map((r) => r.status).sort()).toEqual(["done", "failed"]);
  });

  it("the old failure rows of the required-attribute error are removed by the 0005 migration, the others stay", async () => {
    const dist = fileURLToPath(import.meta.resolve("@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js"));
    const sql = readFileSync(path.join(path.dirname(dist), "../../migrations/0005_connect_import_failures.sql"), "utf8");
    const base = { connectionId: cid, projectId: pid, externalVersionId: "v", targetFolderId: folderId, status: "failed" as const, finishedAt: new Date() };
    await handle.db.insert(autodeskFileImports).values([
      { ...base, externalItemId: "old-1", name: "old1.dwg", error: '"Revision" is required. "Pafta Dokuman Adi" is required.' },
      { ...base, externalItemId: "old-2", name: "old2.dwg", error: '"Revision" zorunlu.' },
      { ...base, externalItemId: "old-3", name: "old3.dwg", error: "HTTP 403" },
    ]);
    await handle.db.execute(sql as never);
    const left = (await imports()).filter((r) => r.name.startsWith("old")).map((r) => r.name);
    expect(left).toEqual(["old3.dwg"]);
  });

  it("turning the mirror on keeps the record kinds that go to ACC (#23)", async () => {
    // A connection that never synced records: the mirror used to set syncKinds to [] (nothing comes), with "Tamamlandı" shown.
    await handle.db.update(autodeskConnections).set({ syncKinds: null, lastSyncCompletedAt: null, pushKinds: ["issue"], recordDirection: "both" }).where(eq(autodeskConnections.id, cid));
    const res = await call("POST", `/projects/${pid}/integrations/autodesk/${cid}/mirror`, { externalFolderId: FOLDER, externalFolderPath: "Project Files", pushStates: ["none"], confirmOutbound: true });
    expect(res.statusCode, res.body).toBe(200);
    const [c] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.id, cid));
    expect(c!.syncKinds).toEqual(["issue"]);
    // A kind added to the pushed ones is pulled as well.
    const put = await call("PUT", `/projects/${pid}/integrations/autodesk/${cid}/two-way`, { pushKinds: ["issue", "rfi"] });
    expect(put.statusCode, put.body).toBe(200);
    const [after] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.id, cid));
    expect(after!.syncKinds).toEqual(["issue", "rfi"]);
    await handle.db.delete(jobsTable);
  });
});
