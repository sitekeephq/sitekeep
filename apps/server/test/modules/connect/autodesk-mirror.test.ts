/**
 * "Dokümanları ACC ile eşitle" (Connect 0.13.0), with Autodesk as a fake behind fetch: the connect form's option
 * (write scopes, back with mirror=1), the options the page offers, turning the mirror on (confirmation, project
 * administrators only, other mappings off, automatic sync on, audited), the scan both ways with the same folder
 * structure (ACC folders made in SiteKeep, SiteKeep folders made in ACC), a read-only sign-in queueing no push,
 * Connect's bulk file state (filesAccState) agreeing with the single one, and (Connect 0.13.1) the new-project
 * wizard's ACC step making the same mirror when the project is created.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { decryptSecret, encryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { auditLog, fileVersions, files, folders, jobs as jobsTable, projectMembers, projects, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { capability } from "../../../src/sdk/capabilities.js";
import {
  autodeskConnections,
  autodeskFileImports,
  autodeskFilePushes,
  autodeskFolderMappings,
  autodeskSetupGrants,
} from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { scanMappings } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/push-files.js";
import type { OAuthState } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/oauth.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const WRITE = "data:read data:write data:create account:read";

/** The fake ACC: Project Files with subfolders and files; every call it got. */
const acc = {
  folders: new Map<string, { name: string; parent: string }>(),
  items: new Map<string, { name: string; folder: string; versions: { id: string; storage: string; n: number }[] }>(),
};
let seq = 0;
const calls: { method: string; url: URL }[] = [];

function folderContents(folder: string) {
  const subfolders = [...acc.folders].filter(([, f]) => f.parent === folder).map(([id, f]) => ({ type: "folders", id, attributes: { displayName: f.name } }));
  const items = [...acc.items].filter(([, i]) => i.folder === folder);
  return {
    data: [...subfolders, ...items.map(([id, i]) => ({ type: "items", id, attributes: { displayName: i.name }, relationships: { tip: { data: { id: i.versions.at(-1)!.id } } } }))],
    included: items.map(([id, i]) => {
      const v = i.versions.at(-1)!;
      return { type: "versions", id: v.id, attributes: { name: i.name, versionNumber: v.n, storageSize: 10, extension: { data: {} } }, relationships: { item: { data: { id } }, storage: { data: { id: v.storage } } } };
    }),
  };
}

function fakeAcc(input: unknown, init?: RequestInit): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : "";
  calls.push({ method, url });
  const p = url.pathname;
  const parsed = () => (body ? (JSON.parse(body) as any) : {});
  if (p === "/authentication/v2/token") return json({ access_token: `at-${++seq}`, refresh_token: `rt-${seq}`, expires_in: 3600, scope: WRITE });
  if (url.host === "s3.test") return method === "GET" ? new Response("acc-bytes", { status: 200 }) : new Response(null, { status: 200, headers: { etag: `"e${seq}"` } });
  if (p === "/project/v1/hubs") return json({ data: [{ id: "b.hub", type: "hubs", attributes: { name: "7D", region: "US", extension: { type: "hubs:autodesk.bim360:Account" } } }] });
  if (p.endsWith("/topFolders")) return json({ data: [{ type: "folders", id: "urn:plans", attributes: { displayName: "Plans" } }, { type: "folders", id: "urn:pf", attributes: { displayName: "Project Files" } }] });
  const contents = /\/folders\/([^/]+)\/contents$/.exec(p);
  if (contents) return json(folderContents(decodeURIComponent(contents[1]!)));
  const version = /\/data\/v1\/projects\/[^/]+\/versions\/([^/]+)$/.exec(p);
  if (version && method === "GET") {
    const id = decodeURIComponent(version[1]!);
    for (const [itemId, item] of acc.items) {
      const v = item.versions.find((x) => x.id === id);
      if (v) return json({ data: { id, attributes: { name: item.name, versionNumber: v.n, storageSize: 9 }, relationships: { item: { data: { id: itemId } }, storage: { data: { id: v.storage } } } } });
    }
    return json({ message: "no version" }, 404);
  }
  if (p.includes("/signeds3download")) return json({ url: "https://s3.test/download" });
  if (p.endsWith("/storage") && method === "POST") return json({ data: { id: `urn:adsk.objects:os.object:wip.dm.prod/obj-${++seq}.rvt` } });
  if (p.includes("/signeds3upload")) return method === "GET" ? json({ uploadKey: "up-1", urls: [`https://s3.test/part-${seq}`] }) : json({ ok: true });
  if (p.endsWith("/items") && method === "POST") {
    const b = parsed();
    const id = `urn:item-${++seq}`;
    const v = { id: `urn:ver-${seq}-1`, storage: b.included[0].relationships.storage.data.id, n: 1 };
    acc.items.set(id, { name: b.included[0].attributes.name, folder: b.data.relationships.parent.data.id, versions: [v] });
    return json({ data: { id }, included: [{ id: v.id, attributes: { versionNumber: 1 } }] }, 201);
  }
  const tip = /\/items\/([^/]+)\/tip$/.exec(p);
  if (tip) return json({ message: "no item" }, 404);
  if (p.endsWith("/folders") && method === "POST") {
    const b = parsed();
    const id = `urn:fold-${++seq}`;
    acc.folders.set(id, { name: b.data.attributes.name, parent: b.data.relationships.parent.data.id });
    return json({ data: { id } }, 201);
  }
  if (p.endsWith("/custom-attribute-definitions")) return json({ results: [] });
  return json({ message: `unexpected ${method} ${p}` }, 500);
}

describe("Forma Eşitleme: documents mirror (Connect 0.13.0)", () => {
  const key = Buffer.alloc(32, 23);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let storage: LocalStorage;
  let dataDir: string;
  let admin: string;
  let member: string;
  let adminId: string;
  let pid: string;
  let root: string;
  let cid: string;

  const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, as = admin) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { cookie: as, "accept-language": "en" }, ...(payload ? { payload: payload as object } : {}) });
  const login = async (email: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "Sifre-1234567" } });
    return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  };
  const base = () => `/projects/${pid}/integrations/autodesk/${cid}`;

  async function upload(folderId: string, name: string) {
    const obj = await storage.put(Readable.from([Buffer.from(`${name} ${Math.random()}`)]), `projects/${pid}/files`);
    const [f] = await handle.db.insert(files).values({ projectId: pid, folderId, name, createdBy: adminId }).returning();
    const [v] = await handle.db.insert(fileVersions).values({ fileId: f!.id, version: 1, storageKey: obj.key, size: obj.size, sha256: "x", uploadedAt: new Date(Date.now() + 1000) }).returning();
    return { fileId: f!.id, versionId: v!.id };
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-mirror-"));
    handle = await openDb("memory://");
    storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({
      db: handle.db,
      storage,
      jobs,
      secretKey: key,
      webUrl: "https://app.sitekeep.test",
      autodeskAuth: { clientId: "app-client", clientSecret: "s", callbackUrl: "https://app.sitekeep.test/api/v1/integrations/autodesk/callback" },
    });
    const hash = await hashPassword("Sifre-1234567");
    const [a, m] = await handle.db
      .insert(users)
      .values([
        { email: "admin@mirror.test", name: "Admin", passwordHash: hash, isAdmin: true },
        { email: "uye@mirror.test", name: "Üye", passwordHash: hash },
      ])
      .returning();
    adminId = a!.id;
    admin = await login("admin@mirror.test");
    pid = (await call("POST", "/projects", { code: "MR", name: "Mirror", template: "empty" })).json().id;
    await handle.db.insert(projectMembers).values({ projectId: pid, userId: m!.id });
    member = await login("uye@mirror.test");
    root = (await handle.db.select({ id: projects.rootFolderId }).from(projects).where(eq(projects.id, pid)))[0]!.id!;
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => fakeAcc(input, init));
    calls.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("the connect form's option asks for the write scopes and comes back with mirror=1", async () => {
    const start = await call("POST", `/projects/${pid}/integrations/autodesk/connect`, { externalProjectId: "b.acc-1", externalHubId: "b.hub", name: "Yeşilvadi", mirror: true });
    expect(start.statusCode, start.body).toBe(200);
    expect(new URL(start.json().authorizeUrl).searchParams.get("scope")).toBe(WRITE);
    const stateCookie = start.cookies.find((k) => k.name === "cde_autodesk_oauth")!.value;
    const state = JSON.parse(decryptSecret(key, stateCookie)) as OAuthState;
    expect(state.mirror).toBe(true);
    const back = await app.inject({ method: "GET", url: `/api/v1/integrations/autodesk/callback?code=c1&state=${state.nonce}`, headers: { cookie: `cde_autodesk_oauth=${stateCookie}` } });
    expect(back.headers.location).toBe(`/projects/${pid}/forma-esitleme?autodesk=connected&mirror=1`);
    cid = start.json().connection.id;
    // Without the option: the read scopes, and no mirror=1.
    const plain = await call("POST", `/projects/${pid}/integrations/autodesk/connect`, { externalProjectId: "b.acc-2" });
    expect(new URL(plain.json().authorizeUrl).searchParams.get("scope")).toBe("data:read account:read");
  });

  it("offers Project Files first and, for a project without ISO states, the folders without a state; members may not", async () => {
    acc.folders.set("urn:mimari", { name: "Mimari", parent: "urn:pf" });
    acc.folders.set("urn:planlar", { name: "Planlar", parent: "urn:mimari" });
    acc.items.set("urn:acc-item", { name: "Istasyon.rvt", folder: "urn:planlar", versions: [{ id: "urn:acc-v1", storage: "urn:adsk.objects:os.object:wip.dm.prod/ist.rvt", n: 1 }] });
    const res = await call("GET", `${base()}/mirror/options`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ rootFolderId: root, suggested: { id: "urn:pf", path: "Project Files" }, usesIsoStates: false, pushStates: ["none"], otherMappings: 0 });
    expect(res.json().accFolders.map((f: { path: string }) => f.path)).toEqual(["Project Files", "Project Files/Mimari", "Plans"]);
    expect((await call("GET", `${base()}/mirror/options`, undefined, member)).statusCode).toBe(403);
    expect((await call("POST", `${base()}/mirror`, { externalFolderId: "urn:pf", pushStates: ["none"], confirmOutbound: true }, member)).statusCode).toBe(403);
  });

  it("turns the mirror on after the confirmation: root ↔ Project Files both ways, other mappings off, automatic sync on, audited", async () => {
    const [other] = await handle.db.insert(autodeskFolderMappings).values({ connectionId: cid, projectId: pid, folderId: root, externalFolderId: "urn:plans", direction: "in" }).returning();
    const body = { externalFolderId: "urn:pf", externalFolderPath: "Project Files", pushStates: ["none"], intervalMinutes: 15 };
    expect((await call("POST", `${base()}/mirror`, body)).statusCode).toBe(409);
    const res = await call("POST", `${base()}/mirror`, { ...body, confirmOutbound: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ mapping: { folderId: root, externalFolderId: "urn:pf", direction: "both", mirror: true, pushStates: ["none"] }, turnedOff: 1, needsWriteReconnect: false, scanQueued: true });
    // The other mapping is kept but off: no file goes to two places.
    const mappings = await handle.db.select().from(autodeskFolderMappings).where(eq(autodeskFolderMappings.connectionId, cid));
    expect(mappings.find((m) => m.id === other!.id)?.enabled).toBe(false);
    const [c] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.id, cid));
    expect(c).toMatchObject({ enabled: true, intervalMinutes: 15, syncKinds: ["issue"] });
    expect(c!.outboundEnabledAt).toBeTruthy();
    const actions = (await handle.db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.projectId, pid))).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["autodesk.outbound_enabled", "autodesk.mirror_saved"]));
    await handle.db.delete(autodeskFolderMappings).where(eq(autodeskFolderMappings.id, other!.id));
    await handle.db.delete(jobsTable);
  });

  it("scans both ways with the same folders: ACC folders made in SiteKeep, a new SiteKeep file sent to the same path in ACC", async () => {
    const statik = (await handle.db.insert(folders).values({ projectId: pid, parentId: root, name: "Statik", createdBy: adminId }).returning())[0]!.id;
    const local = await upload(statik, "Kolon.rvt");
    const r = await scanMappings({ db: handle.db, jobs, storage, secretKey: key } as never, cid);
    expect(r).toMatchObject({ queuedOut: 1, queuedIn: 1 });
    // ACC → SiteKeep: Mimari/Planlar made under the root (audited), the ACC file queued there.
    const made = await handle.db.select().from(folders).where(and(eq(folders.projectId, pid), isNull(folders.deletedAt)));
    const mimari = made.find((f) => f.name === "Mimari" && f.parentId === root);
    const planlar = made.find((f) => f.name === "Planlar" && f.parentId === mimari?.id);
    expect(planlar).toBeTruthy();
    const [imp] = await handle.db.select().from(autodeskFileImports).where(eq(autodeskFileImports.connectionId, cid));
    expect(imp).toMatchObject({ name: "Istasyon.rvt", targetFolderId: planlar!.id, sourcePath: "Project Files/Mimari/Planlar" });
    const created = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, pid), eq(auditLog.action, "folder.created")));
    expect(created.some((x) => (x.details as { source?: string }).source === "autodesk_mirror")).toBe(true);
    // SiteKeep → ACC: Statik made in Project Files and the file uploaded into it.
    await jobs.drain();
    const [push] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.fileId, local.fileId));
    expect(push).toMatchObject({ status: "done", action: "new" });
    const statikAcc = [...acc.folders].find(([, f]) => f.name === "Statik" && f.parent === "urn:pf");
    expect(statikAcc).toBeTruthy();
    expect(acc.items.get(push!.externalItemId!)).toMatchObject({ name: "Kolon.rvt", folder: statikAcc![0] });
    // The imported file is not sent back; a second scan finds nothing new either way.
    const again = await scanMappings({ db: handle.db, jobs, storage, secretKey: key } as never, cid);
    expect(again).toEqual({ queuedOut: 0, queuedIn: 0 });
  });

  it("the bulk file state agrees with the single one (origin, push, mapping)", async () => {
    const acc2 = capability("connect.autodesk") as unknown as {
      fileAccState(db: unknown, pid: string, fileId: string, versionId?: string): Promise<unknown>;
      filesAccState(db: unknown, pid: string, refs: { fileId: string; versionId: string }[]): Promise<Map<string, unknown>>;
    };
    const rows = await handle.db.select({ fileId: fileVersions.fileId, versionId: fileVersions.id }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(eq(files.projectId, pid));
    const extra = await upload(root, "Yeni.rvt");
    const refs = [...rows, extra];
    const bulk = await acc2.filesAccState(handle.db, pid, refs);
    expect(bulk.size).toBe(refs.length);
    for (const r of refs) expect(bulk.get(r.versionId)).toEqual(await acc2.fileAccState(handle.db, pid, r.fileId, r.versionId));
    expect(bulk.get(extra.versionId)).toMatchObject({ origin: null, push: null, mapping: { direction: "both", folderState: null, sendsThisState: true, outboundEnabled: true } });
    // Another project's file is not answered for this one.
    expect((await acc2.filesAccState(handle.db, "00000000-0000-4000-8000-000000000000", refs)).get(extra.versionId)).toMatchObject({ origin: null, push: null, mapping: null });
  });

  it("a read-only sign-in: the mirror asks for write first, and the scan queues no push that would only be blocked", async () => {
    await handle.db.update(autodeskConnections).set({ scopes: ["data:read", "account:read"] }).where(eq(autodeskConnections.id, cid));
    const res = await call("POST", `${base()}/mirror`, { externalFolderId: "urn:pf", externalFolderPath: "Project Files", pushStates: ["none"], confirmOutbound: true });
    expect(res.json()).toMatchObject({ needsWriteReconnect: true });
    const two = (await call("GET", `${base()}/two-way`)).json();
    expect(two.needsWriteReconnect).toBe(true);
    const later = await upload(root, "Sonra.rvt");
    await scanMappings({ db: handle.db, jobs, storage, secretKey: key } as never, cid);
    expect(await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.fileId, later.fileId))).toEqual([]);
  });

  it("new-project wizard: the ACC step's mirror (on by default) is made when the project is created, audited, first scan queued", async () => {
    const grant = async (scopes: string) =>
      (
        await handle.db
          .insert(autodeskSetupGrants)
          .values({
            userId: adminId,
            clientId: "app-client",
            accessTokenEnc: encryptSecret(key, "wizard-at"),
            refreshTokenEnc: encryptSecret(key, "wizard-rt"),
            tokenExpiresAt: new Date(Date.now() + 3_600_000),
            scopes: scopes.split(" "),
            expiresAt: new Date(Date.now() + 3_600_000),
          })
          .returning()
      )[0]!.id;
    const value = (grantId: string, mirror: Record<string, unknown>) => ({
      grantId,
      hubId: "b.hub",
      projectId: "b.acc-9",
      projectName: "Tramvay",
      region: "US",
      recordDirection: "in",
      mirror,
      // Proposed by the step but not used while the mirror is on.
      mappings: [{ externalFolderId: "urn:shared", externalFolderPath: "Project Files/Shared", folderPath: "20-SHARED", direction: "in" }],
    });
    const request = { templateId: "iso19650-yapim-en", language: "en", slotCompanies: {}, code: "WZM", name: "Wizard mirror" };
    const on = { on: true, externalFolderId: "urn:pf", externalFolderPath: "Project Files", pushStates: ["shared", "published"] };

    // A read-only wizard sign-in cannot mirror (it sends to ACC): the dry run says so, as it does for "out" mappings.
    const readOnly = await grant("data:read account:read");
    const blocked = (await call("POST", "/projects/setup/preview", { ...request, extensions: { "connect.autodesk": value(readOnly, on) } })).json();
    expect(blocked.ok).toBe(false);
    expect(blocked.errors.join(" ")).toMatch(/write/i);
    // On without an ACC folder: the dry run asks for one.
    const g = await grant(WRITE);
    const noFolder = (await call("POST", "/projects/setup/preview", { ...request, extensions: { "connect.autodesk": value(g, { on: true, externalFolderId: null, pushStates: ["shared"] }) } })).json();
    expect(noFolder.ok).toBe(false);
    expect(noFolder.errors.join(" ")).toMatch(/mirror/);
    const dry = (await call("POST", "/projects/setup/preview", { ...request, extensions: { "connect.autodesk": value(g, on) } })).json();
    expect(dry.ok, JSON.stringify(dry.errors)).toBe(true);
    expect(dry.warnings.join(" ")).toMatch(/leave SiteKeep/);

    const created = await call("POST", "/projects/from-template", { ...request, extensions: { "connect.autodesk": value(g, on) } });
    expect(created.statusCode, created.body).toBe(200);
    const wpid = created.json().id as string;
    expect(created.json().extensions).toMatchObject([{ id: "connect.autodesk", status: "applied" }]);
    expect(created.json().extensions[0].notes.join(" ")).toMatch(/mirrored with ACC Project Files/);
    const [project] = await handle.db.select().from(projects).where(eq(projects.id, wpid));
    const [c] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.projectId, wpid));
    // Same as Forma Eşitleme's connect form: write scopes, sending on, automatic sync on; the records keep the step's direction.
    expect(c).toMatchObject({ externalProjectId: "b.acc-9", enabled: true, recordDirection: "in", syncKinds: null });
    expect(c!.outboundEnabledAt).toBeInstanceOf(Date);
    const ms = await handle.db.select().from(autodeskFolderMappings).where(eq(autodeskFolderMappings.connectionId, c!.id));
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ folderId: project!.rootFolderId, externalFolderId: "urn:pf", externalFolderPath: "Project Files", direction: "both", mirror: true, enabled: true, pushStates: ["shared", "published"], createdBy: adminId });
    const actions = (await handle.db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.projectId, wpid))).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["autodesk.connected_from_setup", "autodesk.outbound_enabled", "autodesk.mirror_saved"]));
    const queued = await handle.db.select().from(jobsTable).where(eq(jobsTable.kind, "autodesk_mapping_scan"));
    expect(queued.some((j) => (j.payload as { connectionId?: string }).connectionId === c!.id)).toBe(true);
    await handle.db.delete(jobsTable);
  });

  it("new-project wizard: with the mirror turned off the step's per-folder mappings are made, as before", async () => {
    const [row] = await handle.db
      .insert(autodeskSetupGrants)
      .values({ userId: adminId, clientId: "app-client", accessTokenEnc: encryptSecret(key, "at"), refreshTokenEnc: encryptSecret(key, "rt"), tokenExpiresAt: new Date(Date.now() + 3_600_000), scopes: ["data:read", "account:read"], expiresAt: new Date(Date.now() + 3_600_000) })
      .returning();
    const created = await call("POST", "/projects/from-template", {
      templateId: "iso19650-yapim-en",
      language: "en",
      slotCompanies: {},
      code: "WZO",
      name: "Wizard mappings",
      extensions: {
        "connect.autodesk": {
          grantId: row!.id,
          hubId: "b.hub",
          projectId: "b.acc-10",
          recordDirection: "in",
          mirror: { on: false, externalFolderId: "urn:pf", pushStates: ["shared"] },
          mappings: [{ externalFolderId: "urn:shared", externalFolderPath: "Project Files/Shared", folderPath: "20-SHARED", direction: "in" }],
        },
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    const [c] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.projectId, created.json().id));
    expect(c!.outboundEnabledAt).toBeNull();
    const ms = await handle.db.select().from(autodeskFolderMappings).where(eq(autodeskFolderMappings.connectionId, c!.id));
    expect(ms.map((m) => [m.externalFolderPath, m.direction, m.mirror])).toEqual([["Project Files/Shared", "in", false]]);
    await handle.db.delete(jobsTable);
  });

  it("interval and the automatic sync can be changed on the page", async () => {
    const res = await call("PATCH", base(), { intervalMinutes: 60 });
    expect(res.json()).toMatchObject({ intervalMinutes: 60, enabled: true });
    await handle.db.update(autodeskConnections).set({ refreshTokenEnc: encryptSecret(key, "rt") }).where(eq(autodeskConnections.id, cid));
  });
});
