/**
 * Two-way Forma sync (Connect 0.7.0, issue #204 item 5), with Autodesk as a fake behind fetch:
 * the new-project wizard's ACC step (Autodesk sign-in round trip, hubs, folders, dry run, create), file
 * pushes (upload + new version, WIP left out, idempotent on retry), record pushes (create / update / comments
 * without duplicates), loop prevention, both conflict rules and the manual list, the deletion policy, the
 * write-scope reconnect, the privacy switches and the project-manager-only, audited switch-on.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { decryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { auditLog, fileVersions, files, folders, issues, jobs as jobsTable, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { setConnectionEnabled, setKillSwitch } from "../../../src/privacy/settings.js";
import {
  autodeskConflicts,
  autodeskConnections,
  autodeskFilePushes,
  autodeskFolderMappings,
  autodeskSetupGrants,
  externalEntityLinks,
} from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { enqueueAutodeskSync } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/sync.js";
import { runFilePush } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/push-files.js";
import { PUSH_SOON_DELAY_MS, queuePushSoon, startPushSoon } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/push-soon.js";
import { emitVersionAdded } from "../../../src/files/version-events.js";
import { pushRecords, resetPushCaches } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/push-records.js";
import type { OAuthState } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/oauth.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const WRITE = "data:read data:write data:create account:read";
const READ = "data:read account:read";

/** The fake ACC: what it holds and every call it got. */
const acc = {
  tokenScope: WRITE,
  issues: new Map<string, Record<string, unknown>>(),
  items: new Map<string, { name: string; folder: string; versions: { id: string; storage: string; n: number }[] }>(),
  folders: new Map<string, { name: string; parent: string }>(),
  attributes: [] as { version: string; body: unknown }[],
  s3Status: 200,
  // ACC's clock: a day behind, then a minute per change.
  clock: Date.now() - 86_400_000,
};
let seq = 0;
const calls: { method: string; url: URL; body: string }[] = [];
const writes = () => calls.filter((c) => c.method !== "GET" && !c.url.pathname.includes("/authentication/"));
const tick = () => new Date((acc.clock += 60_000)).toISOString();

function folderContents(folder: string) {
  const subfolders = [...acc.folders].filter(([, f]) => f.parent === folder).map(([id, f]) => ({ type: "folders", id, attributes: { displayName: f.name } }));
  const items = [...acc.items].filter(([, i]) => i.folder === folder);
  return {
    data: [...subfolders, ...items.map(([id, i]) => ({ type: "items", id, attributes: { displayName: i.name }, relationships: { tip: { data: { id: i.versions.at(-1)!.id } } } }))],
    included: items.map(([, i]) => {
      const v = i.versions.at(-1)!;
      return { type: "versions", id: v.id, attributes: { name: i.name, versionNumber: v.n, storageSize: 10 }, relationships: { storage: { data: { id: v.storage } } } };
    }),
  };
}

function fakeAcc(input: unknown, init?: RequestInit): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
  calls.push({ method, url, body });
  const p = url.pathname;
  const parsed = () => (body ? (JSON.parse(body) as any) : {});
  if (p === "/authentication/v2/token") return json({ access_token: `at-${++seq}`, refresh_token: `rt-${seq}`, expires_in: 3600, scope: acc.tokenScope });
  if (url.host === "s3.test") return new Response(null, { status: acc.s3Status, headers: { etag: `"e${seq}"` } });
  if (p === "/project/v1/hubs") return json({ data: [{ id: "b.hub", type: "hubs", attributes: { name: "7Dimensions", region: "US", extension: { type: "hubs:autodesk.bim360:Account" } } }] });
  if (p === "/project/v1/hubs/b.hub/projects") return json({ data: [{ id: "b.acc-1", attributes: { name: "Metro Hattı" } }] });
  if (p.endsWith("/topFolders")) return json({ data: [{ type: "folders", id: "urn:pf", attributes: { displayName: "Project Files" } }] });
  const contents = /\/folders\/([^/]+)\/contents$/.exec(p);
  if (contents) return json(folderContents(decodeURIComponent(contents[1]!)));
  if (p.endsWith("/storage") && method === "POST") return json({ data: { id: `urn:adsk.objects:os.object:wip.dm.prod/obj-${++seq}.pdf` } });
  if (p.includes("/signeds3upload")) return method === "GET" ? json({ uploadKey: "up-1", urls: [`https://s3.test/part-${seq}`] }) : json({ ok: true });
  if (p.endsWith("/items") && method === "POST") {
    const b = parsed();
    const id = `urn:item-${++seq}`;
    const v = { id: `urn:ver-${seq}-1`, storage: b.included[0].relationships.storage.data.id, n: 1 };
    acc.items.set(id, { name: b.included[0].attributes.name, folder: b.data.relationships.parent.data.id, versions: [v] });
    return json({ data: { id }, included: [{ id: v.id, attributes: { versionNumber: 1 } }] }, 201);
  }
  if (p.endsWith("/versions") && method === "POST") {
    const b = parsed();
    const item = acc.items.get(b.data.relationships.item.data.id)!;
    const v = { id: `urn:ver-${++seq}`, storage: b.data.relationships.storage.data.id, n: item.versions.length + 1 };
    item.versions.push(v);
    return json({ data: { id: v.id, attributes: { versionNumber: v.n } } }, 201);
  }
  const tip = /\/items\/([^/]+)\/tip$/.exec(p);
  if (tip) {
    const item = acc.items.get(decodeURIComponent(tip[1]!));
    if (!item) return json({ message: "no item" }, 404);
    const v = item.versions.at(-1)!;
    return json({ data: { id: v.id, attributes: { versionNumber: v.n }, relationships: { storage: { data: { id: v.storage } } } } });
  }
  if (p.endsWith("/folders") && method === "POST") {
    const b = parsed();
    const id = `urn:fold-${++seq}`;
    acc.folders.set(id, { name: b.data.attributes.name, parent: b.data.relationships.parent.data.id });
    return json({ data: { id } }, 201);
  }
  if (p.endsWith("/custom-attribute-definitions")) return json({ results: [{ id: 7, name: "Revision", type: "string" }, { id: 8, name: "Uygunluk", type: "string" }] });
  if (p.endsWith("/custom-attributes:batch-update")) {
    acc.attributes.push({ version: decodeURIComponent(p.split("/versions/")[1]!.split("/")[0]!), body: parsed() });
    return json({});
  }
  if (p.endsWith("/issue-types")) return json({ results: [{ id: "t1", isActive: true, subtypes: [{ id: "sub-1", isActive: true }] }] });
  const issueOne = /\/issues\/v1\/projects\/acc-1\/issues\/([^/]+)$/.exec(p);
  if (issueOne && method === "PATCH") {
    const id = decodeURIComponent(issueOne[1]!);
    const cur = acc.issues.get(id);
    if (!cur) return json({ detail: "not found" }, 404);
    const next = { ...cur, ...parsed(), updatedAt: tick() };
    acc.issues.set(id, next);
    return json(next);
  }
  if (/\/issues\/[^/]+\/comments$/.test(p) && method === "POST") return json({ id: `c-${++seq}`, body: parsed().body }, 201);
  if (p.endsWith("/acc-1/issues") && method === "POST") {
    const id = `i-${++seq}`;
    const at = tick();
    const issue = { id, displayId: seq, ...parsed(), createdAt: at, updatedAt: at };
    acc.issues.set(id, issue);
    return json(issue, 201);
  }
  if (p.endsWith("/acc-1/issues")) {
    const since = url.searchParams.get("filter[updatedAt]")?.replace(/\.\.$/, "");
    return json({ results: [...acc.issues.values()].filter((i) => !since || String(i.updatedAt) >= since), pagination: { hasMore: false } });
  }
  // Connect 0.8.0: custom fields are matched to ACC's issue attribute definitions; comments are read back.
  if (p.endsWith("/issue-attribute-definitions")) return json({ results: [], pagination: { hasMore: false } });
  if (/\/issues\/[^/]+\/comments$/.test(p) && method === "GET") return json({ results: [], pagination: { hasMore: false } });
  if (p.endsWith("/rfis") && method === "POST") return json({ id: `r-${++seq}`, ...parsed(), updatedAt: tick() }, 201);
  return json({ message: `unexpected ${method} ${p}` }, 500);
}

describe("Forma Sync, two-way (Connect 0.7.0)", () => {
  const key = Buffer.alloc(32, 21);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let storage: LocalStorage;
  let dataDir: string;
  let cookie: string;
  let memberCookie: string;
  let pid: string;
  let cid: string;

  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, as = cookie) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { cookie: as, "accept-language": "en" }, ...(payload ? { payload: payload as object } : {}) });
  const login = async (email: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "Sifre-1234567" } });
    return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  };
  const conn = async () => (await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.id, cid)))[0]!;
  const base = () => `/projects/${pid}/integrations/autodesk/${cid}`;

  /** A file version in a folder, uploaded now (after SiteKeep → ACC was turned on). */
  async function addVersion(folderId: string, name: string, fileId?: string) {
    const obj = await storage.put(Readable.from([Buffer.from(`%PDF ${name} ${Math.random()}`)]), `projects/${pid}/files`);
    let id = fileId;
    let version = 1;
    if (!id) id = (await handle.db.insert(files).values({ projectId: pid, folderId, name }).returning())[0]!.id;
    else {
      const [f] = await handle.db.select().from(files).where(eq(files.id, id));
      version = f!.currentVersion + 1;
      await handle.db.update(files).set({ currentVersion: version }).where(eq(files.id, id));
    }
    const [v] = await handle.db
      .insert(fileVersions)
      .values({ fileId: id, version, storageKey: obj.key, size: obj.size, sha256: "x", revisionCode: `P0${version}`, suitabilityCode: "S2", uploadedAt: new Date(Date.now() + 1000) })
      .returning();
    return { fileId: id, versionId: v!.id };
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-two-way-"));
    handle = await openDb("memory://");
    storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({
      db: handle.db,
      storage,
      jobs,
      secretKey: key,
      webUrl: "https://app.sitekeep.test",
      autodeskAuth: { clientId: "app-client", callbackUrl: "https://app.sitekeep.test/api/v1/integrations/autodesk/callback" },
    });
    const hash = await hashPassword("Sifre-1234567");
    await handle.db.insert(users).values([
      { email: "admin@tw.test", name: "Admin", passwordHash: hash, isAdmin: true },
      { email: "uye@tw.test", name: "Üye", passwordHash: hash },
    ]);
    cookie = await login("admin@tw.test");
    memberCookie = await login("uye@tw.test");
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => fakeAcc(input, init));
    calls.length = 0;
    acc.s3Status = 200;
    resetPushCaches();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await setKillSwitch(handle.db, false, null).catch(() => undefined);
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe("new-project wizard: Connect to ACC / Forma", () => {
    it("signs in to Autodesk from the wizard and comes back to it with the sign-in kept (write scopes asked)", async () => {
      expect((await call("GET", "/integrations/autodesk/setup")).json()).toMatchObject({ configured: true, grant: null });
      expect((await call("GET", "/integrations/autodesk/setup", undefined, memberCookie)).statusCode).toBe(403);
      const start = await call("POST", "/integrations/autodesk/setup/authorize", { write: true });
      expect(start.statusCode, start.body).toBe(200);
      const authorize = new URL(start.json().authorizeUrl);
      expect(authorize.searchParams.get("scope")).toBe(WRITE);
      const stateCookie = start.cookies.find((k) => k.name === "cde_autodesk_oauth")!.value;
      const state = JSON.parse(decryptSecret(key, stateCookie)) as OAuthState;
      expect(state.purpose).toBe("setup");
      acc.tokenScope = WRITE;
      const back = await app.inject({ method: "GET", url: `/api/v1/integrations/autodesk/callback?code=c1&state=${state.nonce}`, headers: { cookie: `cde_autodesk_oauth=${stateCookie}` } });
      expect(back.statusCode).toBe(302);
      expect(back.headers.location).toBe("/home?newProject=1&autodesk=setup");
      const setup = (await call("GET", "/integrations/autodesk/setup")).json();
      expect(setup.grant).toMatchObject({ write: true });
      // A read-only sign-in asks only for the read scopes.
      const read = new URL((await call("POST", "/integrations/autodesk/setup/authorize", {})).json().authorizeUrl);
      expect(read.searchParams.get("scope")).toBe(READ);
      // Cancelled at Autodesk: back to the wizard.
      const cancelled = await app.inject({ method: "GET", url: "/api/v1/integrations/autodesk/callback?error=access_denied", headers: { cookie: `cde_autodesk_oauth=${stateCookie}` } });
      expect(cancelled.headers.location).toBe("/home?newProject=1&autodesk=cancelled");
    });

    it("lists hubs, projects and folders with the wizard sign-in, checks the step in the dry run and connects on create", async () => {
      acc.folders.set("urn:shared", { name: "Shared", parent: "urn:pf" });
      acc.folders.set("urn:published", { name: "Published", parent: "urn:pf" });
      const grant = (await call("GET", "/integrations/autodesk/setup")).json().grant;
      const catalog = (await call("GET", `/integrations/autodesk/setup/catalog?grant=${grant.id}`)).json();
      expect(catalog.hubs).toMatchObject([{ id: "b.hub", region: "US", projects: [{ id: "b.acc-1", name: "Metro Hattı" }] }]);
      const top = (await call("GET", `/integrations/autodesk/setup/folders?grant=${grant.id}&hub=b.hub&project=b.acc-1`)).json();
      expect(top.folders.map((f: { name: string }) => f.name)).toEqual(["Project Files"]);
      const below = (await call("GET", `/integrations/autodesk/setup/folders?grant=${grant.id}&hub=b.hub&project=b.acc-1&folder=urn:pf`)).json();
      expect(below.folders.map((f: { name: string }) => f.name)).toEqual(["Published", "Shared"]);

      const value = {
        grantId: grant.id,
        hubId: "b.hub",
        hubName: "7Dimensions",
        projectId: "b.acc-1",
        projectName: "Metro Hattı",
        region: "US",
        recordDirection: "both",
        conflictRule: "latest",
        mappings: [
          { externalFolderId: "urn:shared", externalFolderPath: "Project Files/Shared", folderPath: "20-SHARED", direction: "out" },
          { externalFolderId: "urn:wip-acc", externalFolderPath: "Project Files/WIP", folderPath: "10-WORK IN PROGRESS (WIP)", direction: "out", pushStates: ["wip"] },
        ],
      };
      const request = { templateId: "iso19650-yapim-en", language: "en", slotCompanies: {}, code: "TWO", name: "Two-way" };
      const bad = (await call("POST", "/projects/setup/preview", { ...request, extensions: { "connect.autodesk": { ...value, projectId: null } } })).json();
      expect(bad.ok).toBe(false);
      expect(bad.errors.join(" ")).toMatch(/ACC project/);
      const dry = (await call("POST", "/projects/setup/preview", { ...request, extensions: { "connect.autodesk": value } })).json();
      expect(dry.ok, JSON.stringify(dry.errors)).toBe(true);
      // What will leave SiteKeep, and WIP named explicitly, are said before creating.
      expect(dry.warnings.join(" ")).toMatch(/leave SiteKeep/);
      expect(dry.warnings.join(" ")).toMatch(/Work in progress/);

      const created = await call("POST", "/projects/from-template", { ...request, extensions: { "connect.autodesk": value } });
      expect(created.statusCode, created.body).toBe(200);
      pid = created.json().id;
      expect(created.json().extensions).toMatchObject([{ id: "connect.autodesk", module: "connect", status: "applied" }]);
      const [c] = await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.projectId, pid));
      cid = c!.id;
      expect(c).toMatchObject({ externalProjectId: "b.acc-1", externalHubId: "b.hub", recordDirection: "both", conflictRule: "latest", enabled: true, status: "ready" });
      expect(c!.scopes).toEqual(expect.arrayContaining(["data:write", "data:create"]));
      expect(c!.outboundEnabledAt).toBeInstanceOf(Date);
      const mappings = await handle.db.select().from(autodeskFolderMappings).where(eq(autodeskFolderMappings.connectionId, cid));
      expect(mappings.map((m) => [m.externalFolderPath, m.direction, m.pushStates]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
        ["Project Files/Shared", "out", ["shared", "published"]],
        ["Project Files/WIP", "out", ["wip"]],
      ]);
      // The sign-in is used up; the switch-on is audited.
      expect(await handle.db.select().from(autodeskSetupGrants)).toHaveLength(0);
      const audited = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, pid), eq(auditLog.action, "autodesk.outbound_enabled")));
      expect(audited).toHaveLength(1);
      // Only the Shared mapping goes on from here; the WIP one is turned off for the file tests below.
      await handle.db.update(autodeskFolderMappings).set({ enabled: false }).where(eq(autodeskFolderMappings.externalFolderId, "urn:wip-acc"));
      // The first sync of the wizard is not run by these tests.
      await handle.db.delete(jobsTable);
    });
  });

  describe("files: SiteKeep → ACC", () => {
    let shared: string;
    let wip: string;
    let fileId: string;

    it("uploads a new file of the Shared folder as a new ACC item with its revision and suitability; WIP stays", async () => {
      const fs = await handle.db.select().from(folders).where(eq(folders.projectId, pid));
      shared = fs.find((f) => f.name === "20-SHARED")!.id;
      wip = fs.find((f) => f.state === "wip" && f.parentId === fs.find((x) => x.name === "10-WORK IN PROGRESS (WIP)")!.id)?.id ?? fs.find((f) => f.state === "wip")!.id;
      fileId = (await addVersion(shared, "A-101.pdf")).fileId;
      await addVersion(wip, "WIP-1.pdf");
      const res = await call("POST", `${base()}/push`);
      expect(res.statusCode, res.body).toBe(200);
      await jobs.drain();
      const pushes = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.connectionId, cid));
      expect(pushes.map((p) => [p.name, p.status, p.action, p.error])).toEqual([["A-101.pdf", "done", "new", null]]);
      const item = acc.items.get(pushes[0]!.externalItemId!)!;
      expect(item).toMatchObject({ name: "A-101.pdf", folder: "urn:shared" });
      expect(calls.some((c) => c.method === "PUT" && c.url.host === "s3.test")).toBe(true);
      expect(acc.attributes.at(-1)!.body).toEqual([{ id: 7, value: "P01" }, { id: 8, value: "S2" }]);
      // Privacy: the writes were made as "autodesk-push".
      expect(calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/items"))).toHaveLength(1);
    });

    it("sends the next version as a new ACC version of the same item, never the same version twice", async () => {
      await addVersion(shared, "A-101.pdf", fileId);
      await call("POST", `${base()}/push`);
      await jobs.drain();
      await call("POST", `${base()}/push`);
      await jobs.drain();
      const pushes = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.fileId, fileId));
      expect(pushes.map((p) => p.action).sort()).toEqual(["new", "version"]);
      const item = acc.items.get(pushes[0]!.externalItemId!)!;
      expect(item.versions).toHaveLength(2);
    });

    it("a retry after a crash finds the version it already made instead of making another", async () => {
      const [last] = await handle.db.select().from(autodeskFilePushes).where(and(eq(autodeskFilePushes.fileId, fileId), eq(autodeskFilePushes.action, "version")));
      await handle.db.update(autodeskFilePushes).set({ status: "running", externalVersionId: null }).where(eq(autodeskFilePushes.id, last!.id));
      calls.length = 0;
      await runFilePush(await depsOf(), last!.id);
      const [again] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.id, last!.id));
      expect(again!.status).toBe("done");
      expect(calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/versions"))).toHaveLength(0);
      expect(acc.items.get(last!.externalItemId!)!.versions).toHaveLength(2);
    });

    it("leaves a transient upload failure to the queue's retry (the row is not failed)", async () => {
      await addVersion(shared, "B-200.pdf");
      acc.s3Status = 503;
      await call("POST", `${base()}/push`);
      await jobs.drain();
      const [row] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.name, "B-200.pdf"));
      expect(row!.status).toBe("running");
      const job = (await handle.db.select().from(jobsTable).where(eq(jobsTable.kind, "autodesk_push_file"))).find((j) => j.payload.pushId === row!.id);
      expect(job, JSON.stringify(job)).toMatchObject({ status: "queued" });
      expect(job!.runAfter).toBeInstanceOf(Date);
      await handle.db.delete(jobsTable);
    });

    async function depsOf() {
      return { db: handle.db, storage, jobs, secretKey: key, autodeskAuth: { clientId: "app-client", callbackUrl: "https://app.sitekeep.test/api/v1/integrations/autodesk/callback" }, webUrl: "https://app.sitekeep.test" } as never;
    }
  });

  describe("records: SiteKeep ↔ ACC", () => {
    const deps = () => ({ db: handle.db, storage, jobs, secretKey: key, autodeskAuth: { clientId: "app-client", callbackUrl: "x" } }) as never;
    let issueId: string;
    const linkOf = async (id: string) => (await handle.db.select().from(externalEntityLinks).where(and(eq(externalEntityLinks.nativeId, id), eq(externalEntityLinks.kind, "issue"))))[0]!;
    const issueRow = async (id: string) => (await handle.db.select().from(issues).where(eq(issues.id, id)))[0]!;
    const inbound = async () => {
      await handle.db.update(autodeskConnections).set({ syncKinds: ["issue"], status: "ready" }).where(eq(autodeskConnections.id, cid));
      await enqueueAutodeskSync(handle.db, jobs, cid, "manual", { full: true });
      await jobs.drain();
    };

    it("creates an issue made in SiteKeep in ACC once, then updates it, and sends its comments once", async () => {
      issueId = (await call("POST", `/projects/${pid}/issues`, { title: "Kolon çatlağı", description: "B blok" })).json().id;
      await pushRecords(deps(), cid);
      await pushRecords(deps(), cid);
      const posts = writes().filter((c) => c.method === "POST" && c.url.pathname.endsWith("/acc-1/issues"));
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0]!.body)).toMatchObject({ title: "Kolon çatlağı", status: "open", issueSubtypeId: "sub-1" });
      const link = await linkOf(issueId);
      expect(link.metadata).toMatchObject({ origin: "sitekeep" });
      await call("PATCH", `/projects/${pid}/issues/${issueId}`, { status: "in_review" });
      await call("POST", `/projects/${pid}/issues/${issueId}/comments`, { body: "Kontrol edildi" });
      calls.length = 0;
      await pushRecords(deps(), cid);
      await pushRecords(deps(), cid);
      expect(writes().filter((c) => c.method === "PATCH").map((c) => JSON.parse(c.body).status)).toEqual(["in_review"]);
      expect(writes().filter((c) => c.url.pathname.endsWith("/comments"))).toHaveLength(1);
    });

    it("loop prevention: our own write read back from ACC is not written into SiteKeep, nor sent again", async () => {
      const before = await issueRow(issueId);
      calls.length = 0;
      await inbound();
      expect((await issueRow(issueId)).updatedAt.getTime()).toBe(before.updatedAt.getTime());
      await pushRecords(deps(), cid);
      expect(writes()).toHaveLength(0);
      // An ACC change comes in and is not sent back.
      const ext = (await linkOf(issueId)).externalId;
      acc.issues.set(ext, { ...acc.issues.get(ext)!, title: "Kolon çatlağı (ACC)", updatedAt: tick() });
      await inbound();
      expect((await issueRow(issueId)).title).toBe("Kolon çatlağı (ACC)");
      calls.length = 0;
      await pushRecords(deps(), cid);
      expect(writes()).toHaveLength(0);
    });

    it("both changed, latest change wins: SiteKeep's newer change is kept and sent", async () => {
      const ext = (await linkOf(issueId)).externalId;
      acc.issues.set(ext, { ...acc.issues.get(ext)!, title: "ACC eski", updatedAt: new Date(Date.now() - 3600_000).toISOString() });
      await call("PATCH", `/projects/${pid}/issues/${issueId}`, { title: "SiteKeep yeni" });
      calls.length = 0;
      // The sync brings ACC's side first, then queues the push of SiteKeep's (afterRecordSync).
      await inbound();
      expect((await issueRow(issueId)).title).toBe("SiteKeep yeni");
      expect(writes().filter((c) => c.method === "PATCH").map((c) => JSON.parse(c.body).title)).toEqual(["SiteKeep yeni"]);
    });

    it("both changed, ACC wins (source first): ACC's state is written even when SiteKeep's is newer", async () => {
      await handle.db.update(autodeskConnections).set({ conflictRule: "acc" }).where(eq(autodeskConnections.id, cid));
      const ext = (await linkOf(issueId)).externalId;
      acc.issues.set(ext, { ...acc.issues.get(ext)!, title: "ACC kazanır", updatedAt: tick() });
      await call("PATCH", `/projects/${pid}/issues/${issueId}`, { title: "SiteKeep kaybeder" });
      await handle.db.update(issues).set({ updatedAt: new Date(acc.clock + 3600_000) }).where(eq(issues.id, issueId));
      calls.length = 0;
      await pushRecords(deps(), cid);
      expect(writes().filter((c) => c.method === "PATCH")).toHaveLength(0);
      await inbound();
      expect((await issueRow(issueId)).title).toBe("ACC kazanır");
      await handle.db.update(autodeskConnections).set({ conflictRule: "latest" }).where(eq(autodeskConnections.id, cid));
    });

    it("lists what the rule cannot settle (same time on both sides) and lets a person choose", async () => {
      const ext = (await linkOf(issueId)).externalId;
      await call("PATCH", `/projects/${pid}/issues/${issueId}`, { title: "Yerel" });
      const local = await issueRow(issueId);
      acc.issues.set(ext, { ...acc.issues.get(ext)!, title: "Uzak", updatedAt: local.updatedAt.toISOString() });
      await inbound();
      expect((await issueRow(issueId)).title).toBe("Yerel");
      const list = (await call("GET", `${base()}/conflicts`)).json();
      expect(list).toMatchObject([{ reason: "both_changed", nativeId: issueId }]);
      calls.length = 0;
      await pushRecords(deps(), cid);
      expect(writes()).toHaveLength(0);
      const res = await call("POST", `${base()}/conflicts/${list[0].id}/resolve`, { choice: "acc" });
      expect(res.statusCode, res.body).toBe(200);
      expect((await issueRow(issueId)).title).toBe("Uzak");
      expect((await call("GET", `${base()}/conflicts`)).json()).toEqual([]);
    });

    it("deletion policy: a record deleted in ACC is only listed by default, closed with 'close'; nothing is deleted in ACC", async () => {
      const ext = (await linkOf(issueId)).externalId;
      acc.issues.set(ext, { ...acc.issues.get(ext)!, deleted: true, updatedAt: tick() });
      await inbound();
      expect((await issueRow(issueId)).status).not.toBe("closed");
      expect((await call("GET", `${base()}/conflicts`)).json()).toMatchObject([{ reason: "deleted_in_acc" }]);
      await handle.db.delete(autodeskConflicts);
      await handle.db.update(autodeskConnections).set({ deletionPolicy: "close" }).where(eq(autodeskConnections.id, cid));
      acc.issues.set(ext, { ...acc.issues.get(ext)!, updatedAt: tick() });
      await inbound();
      expect((await issueRow(issueId)).status).toBe("closed");
      // Deleted in SiteKeep: listed (report), never a DELETE to ACC.
      await handle.db.update(autodeskConnections).set({ deletionPolicy: "report" }).where(eq(autodeskConnections.id, cid));
      const other = (await call("POST", `/projects/${pid}/issues`, { title: "Silinecek" })).json().id;
      await pushRecords(deps(), cid);
      expect((await call("DELETE", `/projects/${pid}/issues/${other}`)).statusCode).toBeLessThan(300);
      calls.length = 0;
      await pushRecords(deps(), cid);
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
      expect((await call("GET", `${base()}/conflicts`)).json()).toMatchObject([{ reason: "deleted_in_sitekeep", nativeId: other }]);
    });
  });

  describe("control: scopes, privacy, who may switch it on", () => {
    it("asks for 'Yeniden bağlan (yazma izni gerekiyor)' when a direction needs scopes the sign-in lacks", async () => {
      await handle.db.update(autodeskConnections).set({ scopes: ["data:read", "account:read"] }).where(eq(autodeskConnections.id, cid));
      const s = (await call("GET", `${base()}/two-way`)).json();
      expect(s).toMatchObject({ writeScopes: false, needsWriteReconnect: true });
      expect((await call("POST", `${base()}/push`)).statusCode).toBe(409);
      const re = await call("POST", `/projects/${pid}/integrations/autodesk/${cid}/reconnect`, {});
      expect(new URL(re.json().authorizeUrl).searchParams.get("scope")).toBe(WRITE);
      // A read-only connection keeps working and keeps asking for read scopes only.
      await handle.db.update(autodeskConnections).set({ recordDirection: "in" }).where(eq(autodeskConnections.id, cid));
      await handle.db.update(autodeskFolderMappings).set({ direction: "in" }).where(eq(autodeskFolderMappings.connectionId, cid));
      expect((await call("GET", `${base()}/two-way`)).json().needsWriteReconnect).toBe(false);
      const readOnly = await call("POST", `/projects/${pid}/integrations/autodesk/${cid}/reconnect`, {});
      expect(new URL(readOnly.json().authorizeUrl).searchParams.get("scope")).toBe(READ);
      await handle.db.update(autodeskConnections).set({ recordDirection: "both", scopes: WRITE.split(" ") }).where(eq(autodeskConnections.id, cid));
      await handle.db.update(autodeskFolderMappings).set({ direction: "out" }).where(eq(autodeskFolderMappings.connectionId, cid));
    });

    it("the kill switch and the Privacy Centre switch stop every push before it starts", async () => {
      const admin = (await handle.db.select().from(users).where(eq(users.email, "admin@tw.test")))[0]!;
      await setKillSwitch(handle.db, true, admin.id);
      expect((await call("POST", `${base()}/push`)).statusCode).toBe(403);
      const fs = await handle.db.select().from(folders).where(and(eq(folders.projectId, pid), eq(folders.name, "20-SHARED")));
      const { versionId } = await addVersion(fs[0]!.id, "C-300.pdf");
      const [row] = await handle.db
        .insert(autodeskFilePushes)
        .values({ connectionId: cid, mappingId: (await handle.db.select().from(autodeskFolderMappings).where(eq(autodeskFolderMappings.externalFolderId, "urn:shared")))[0]!.id, projectId: pid, fileId: (await handle.db.select().from(fileVersions).where(eq(fileVersions.id, versionId)))[0]!.fileId, fileVersionId: versionId, name: "C-300.pdf" })
        .returning();
      calls.length = 0;
      const deps = { db: handle.db, storage, jobs, secretKey: key, autodeskAuth: { clientId: "app-client", callbackUrl: "x" } } as never;
      await runFilePush(deps, row!.id);
      await call("POST", `/projects/${pid}/issues`, { title: "Kapalıyken" });
      await pushRecords(deps, cid);
      expect(writes()).toHaveLength(0);
      expect((await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.id, row!.id)))[0]!.status).toBe("blocked");
      expect((await conn()).pushError).toBeTruthy();
      await setKillSwitch(handle.db, false, admin.id);
      // Only "autodesk-push" off: reads go on, writes stop.
      await setConnectionEnabled(handle.db, "autodesk-push", false, admin.id);
      expect((await call("GET", `${base()}/two-way`)).json().outboundBlocked).toBeTruthy();
      await pushRecords(deps, cid);
      expect(writes()).toHaveLength(0);
      await setConnectionEnabled(handle.db, "autodesk-push", true, admin.id);
    });

    it("only the project manager turns sending on, after confirming what is sent; on and off are audited", async () => {
      await handle.db.update(autodeskConnections).set({ recordDirection: "in", outboundEnabledAt: null }).where(eq(autodeskConnections.id, cid));
      await handle.db.update(autodeskFolderMappings).set({ direction: "in" }).where(eq(autodeskFolderMappings.connectionId, cid));
      await call("POST", `/projects/${pid}/members`, { email: "uye@tw.test", isProjectAdmin: false });
      expect((await call("PUT", `${base()}/two-way`, { recordDirection: "both", confirmOutbound: true }, memberCookie)).statusCode).toBe(403);
      const unconfirmed = await call("PUT", `${base()}/two-way`, { recordDirection: "both" });
      expect(unconfirmed.statusCode).toBe(409);
      expect(unconfirmed.json().code ?? unconfirmed.body).toMatch(/autodesk_confirm_outbound/);
      const preview = (await call("GET", `${base()}/two-way/preview`)).json();
      expect(preview.hosts).toContain("developer.api.autodesk.com");
      const on = await call("PUT", `${base()}/two-way`, { recordDirection: "both", confirmOutbound: true });
      expect(on.statusCode, on.body).toBe(200);
      expect((await conn()).outboundEnabledAt).toBeInstanceOf(Date);
      const off = await call("PUT", `${base()}/two-way`, { recordDirection: "in" });
      expect(off.statusCode).toBe(200);
      expect((await conn()).outboundEnabledAt).toBeNull();
      const actions = (await handle.db.select().from(auditLog).where(eq(auditLog.projectId, pid))).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(["autodesk.outbound_enabled", "autodesk.outbound_disabled", "autodesk.two_way_updated"]));
    });
  });

  describe("immediate push and security classes (Connect 0.16.0)", () => {
    let shared: string;
    let wip: string;
    const scanJobs = async () => (await handle.db.select().from(jobsTable).where(eq(jobsTable.kind, "autodesk_mapping_scan"))).filter((j) => j.status === "queued");
    const deps = () => ({ db: handle.db, storage, jobs, secretKey: key, autodeskAuth: { clientId: "app-client", callbackUrl: "https://app.sitekeep.test/api/v1/integrations/autodesk/callback" }, webUrl: "https://app.sitekeep.test" }) as never;
    const event = (folderId: string, v: { fileId: string; versionId: string }, name: string, via: string | null = null) => ({ projectId: pid, folderId, fileId: v.fileId, versionId: v.versionId, version: 1, name, via });
    // The tests above leave sending off: SiteKeep → ACC on again for the Shared mapping only.
    beforeAll(async () => {
      await handle.db.update(autodeskConnections).set({ outboundEnabledAt: new Date(Date.now() - 60_000), scopes: WRITE.split(" ") }).where(eq(autodeskConnections.id, cid));
      await handle.db.update(autodeskFolderMappings).set({ direction: "out" }).where(eq(autodeskFolderMappings.connectionId, cid));
    });
    /** Runs the waiting scan now (its debounce moved to the past), then the pushes it queued. */
    const runScanNow = async () => {
      await handle.db.update(jobsTable).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(jobsTable.kind, "autodesk_mapping_scan"));
      await jobs.drain();
    };

    it("queues the outbound scan right after a version is added in a mapped Shared folder: debounced, one per connection", async () => {
      await handle.db.delete(jobsTable);
      const fs = await handle.db.select().from(folders).where(eq(folders.projectId, pid));
      shared = fs.find((f) => f.name === "20-SHARED")!.id;
      wip = fs.find((f) => f.state === "wip")!.id;
      const v = await addVersion(shared, "PS-300.pdf");
      // The core's event (SDK 0.39.0) reaches Connect's listener.
      const stop = startPushSoon(handle.db, jobs);
      try {
        emitVersionAdded(event(shared, v, "PS-300.pdf", "opencde-documents"));
        await vi.waitFor(async () => expect(await scanJobs()).toHaveLength(1));
      } finally {
        stop();
      }
      const [job] = await scanJobs();
      expect(job!.payload).toEqual({ connectionId: cid, outboundOnly: true });
      expect(job!.runAfter!.getTime()).toBeGreaterThan(Date.now() + 5_000);
      expect(job!.runAfter!.getTime()).toBeLessThanOrEqual(Date.now() + PUSH_SOON_DELAY_MS);
      // A second upload meanwhile shares the waiting scan.
      const w = await addVersion(shared, "PS-301.pdf");
      expect(await queuePushSoon(handle.db, jobs, event(shared, w, "PS-301.pdf"))).toEqual([cid]);
      expect(await scanJobs()).toHaveLength(1);
      await runScanNow();
      const pushes = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.connectionId, cid));
      expect(pushes.filter((p) => p.name.startsWith("PS-30")).map((p) => [p.name, p.status]).sort()).toEqual([
        ["PS-300.pdf", "done"],
        ["PS-301.pdf", "done"],
      ]);
    });

    it("does not queue for a state the mapping does not send, a version from ACC, or a connection whose sending is off", async () => {
      await handle.db.delete(jobsTable);
      const v = await addVersion(wip, "PS-WIP-2.pdf");
      expect(await queuePushSoon(handle.db, jobs, event(wip, v, "PS-WIP-2.pdf"))).toEqual([]);
      const s1 = await addVersion(shared, "PS-302.pdf");
      expect(await queuePushSoon(handle.db, jobs, event(shared, s1, "PS-302.pdf", "autodesk"))).toEqual([]);
      const enabledAt = (await conn()).outboundEnabledAt;
      await handle.db.update(autodeskConnections).set({ outboundEnabledAt: null }).where(eq(autodeskConnections.id, cid));
      expect(await queuePushSoon(handle.db, jobs, event(shared, s1, "PS-302.pdf"))).toEqual([]);
      await handle.db.update(autodeskConnections).set({ outboundEnabledAt: enabledAt }).where(eq(autodeskConnections.id, cid));
      expect(await scanJobs()).toHaveLength(0);
      // The Privacy Centre switch is still checked by each push (blocked, not sent).
      await setConnectionEnabled(handle.db, "autodesk-push", false, null);
      try {
        await queuePushSoon(handle.db, jobs, event(shared, s1, "PS-302.pdf"));
        await runScanNow();
        const [row] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.name, "PS-302.pdf"));
        expect(row!.status).toBe("blocked");
      } finally {
        await setConnectionEnabled(handle.db, "autodesk-push", true, null);
      }
      await handle.db.delete(jobsTable);
    });

    it("never sends a file whose security class restricts outside connections: skipped once with the reason, listed and audited; sent after the class is lowered", async () => {
      await handle.db.delete(jobsTable);
      const v = await addVersion(shared, "PS-400.pdf");
      // "Hassas / Sensitive" of the default list has every rule, restrictOutbound among them.
      await handle.db.update(files).set({ securityClass: "sensitive" }).where(eq(files.id, v.fileId));
      calls.length = 0;
      await call("POST", `${base()}/push`);
      await jobs.drain();
      const [row] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.fileId, v.fileId));
      expect(row).toMatchObject({ status: "skipped", action: "skipped", metadata: { reason: "security_class", securityClass: "sensitive" } });
      expect(row!.error).toMatch(/Güvenlik sınıfı \(Hassas\)/);
      // Nothing of it went to ACC.
      expect(calls.some((c) => c.method !== "GET" && c.body.includes("PS-400.pdf"))).toBe(false);
      expect([...acc.items.values()].some((i) => i.name === "PS-400.pdf")).toBe(false);
      // Visible to a person: the conflict list and the recent pushes; audited once.
      const conflicts = (await call("GET", `${base()}/conflicts`)).json();
      expect(conflicts.find((c: { nativeId: string }) => c.nativeId === v.fileId)).toMatchObject({ reason: "security_class", title: "PS-400.pdf" });
      const pushes = (await call("GET", `${base()}/pushes`)).json();
      expect(pushes.find((p: { name: string }) => p.name === "PS-400.pdf")).toMatchObject({ status: "skipped", error: expect.stringMatching(/Güvenlik sınıfı/) });
      await call("POST", `${base()}/push`);
      await jobs.drain();
      const audited = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "autodesk.push_skipped"), eq(auditLog.targetId, v.fileId)));
      expect(audited).toHaveLength(1);
      expect(audited[0]!.details).toMatchObject({ reason: "security_class", securityClass: "sensitive" });

      // Lowered back to the folder's class: the next scan sends the same version.
      await handle.db.update(files).set({ securityClass: null }).where(eq(files.id, v.fileId));
      await call("POST", `${base()}/push`);
      await jobs.drain();
      const [after] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.fileId, v.fileId));
      expect(after).toMatchObject({ status: "done", action: "new" });
    });

    it("checks the class again right before the upload (raised after the push was queued)", async () => {
      const v = await addVersion(shared, "PS-500.pdf");
      const mapping = (await handle.db.select().from(autodeskFolderMappings).where(and(eq(autodeskFolderMappings.connectionId, cid), eq(autodeskFolderMappings.enabled, true))))[0]!;
      const [queued] = await handle.db
        .insert(autodeskFilePushes)
        .values({ connectionId: cid, mappingId: mapping.id, projectId: pid, fileId: v.fileId, fileVersionId: v.versionId, versionNumber: 1, name: "PS-500.pdf", sizeBytes: 10 })
        .returning();
      await handle.db.update(files).set({ securityClass: "sensitive" }).where(eq(files.id, v.fileId));
      calls.length = 0;
      await runFilePush(deps(), queued!.id);
      const [row] = await handle.db.select().from(autodeskFilePushes).where(eq(autodeskFilePushes.id, queued!.id));
      expect(row).toMatchObject({ status: "skipped", metadata: { reason: "security_class" } });
      expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    });
  });
});
