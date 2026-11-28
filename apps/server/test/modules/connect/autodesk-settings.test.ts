/**
 * Forma Eşitleme, issue #204: a connection that cannot refresh its token (another APS app, refused
 * refresh) becomes needs_reauth, is not retried and notifies once; "Yeniden bağlan" keeps it; the APS
 * app set on Yönetim → Forma Eşitleme (secret encrypted, never returned, saved settings win over the
 * environment), "Bağlantıyı test et" against a fake Autodesk; the admin list of real connections; the
 * merged hub list with the Custom Integration hint; the hub's region on Data Management calls.
 * No call leaves the process: fetch is mocked.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { decryptSecret, encryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { auditLog, notifications, systemSettings, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { autodeskConnections, externalEntityLinks, integrationSyncRuns } from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { AutodeskReauthError, validAccessToken, type OAuthState } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/oauth.js";
import { enqueueAutodeskSync, startAutodeskScheduler } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/sync.js";

const API = "https://developer.api.autodesk.com";
const ENV_CLIENT = "env-client-0001";
const NEW_CLIENT = "saved-client-0002";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Fake Autodesk: answers by path; `seen` keeps every request (url and headers). */
const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
let answer: (url: URL, body: string) => Response = () => json({ message: "unexpected" }, 500);

describe("Forma Eşitleme: APS app, lost sign-ins, regions", () => {
  const key = Buffer.alloc(32, 11);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let dataDir: string;
  let cookie: string;
  let adminId: string;
  let pid: string;

  const call = (method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH", url: string, payload?: unknown, as = cookie) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { cookie: as }, ...(payload ? { payload } : {}) });
  const login = async (email: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "Sifre-1234567" } });
    return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  };
  const row = async (id: string) => (await handle.db.select().from(autodeskConnections).where(eq(autodeskConnections.id, id)))[0]!;
  const reauthNotices = async (userId: string) =>
    handle.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, "autodesk.reauth_required")));
  let seq = 0;
  async function connection(over: Partial<typeof autodeskConnections.$inferInsert> = {}) {
    const [c] = await handle.db
      .insert(autodeskConnections)
      .values({
        projectId: pid,
        clientId: ENV_CLIENT,
        externalProjectId: `b.acc-${++seq}`,
        externalProjectName: `ACC ${seq}`,
        accessTokenEnc: encryptSecret(key, "access"),
        refreshTokenEnc: encryptSecret(key, "refresh"),
        tokenExpiresAt: new Date(0),
        status: "ready",
        enabled: true,
        createdBy: adminId,
        authorizedBy: adminId,
        ...over,
      })
      .returning();
    return c!;
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-settings-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({
      db: handle.db,
      storage,
      jobs,
      secretKey: key,
      webUrl: "https://app.sitekeep.test",
      // The environment's app: the fallback when nothing is saved on the admin screen.
      autodeskAuth: { clientId: ENV_CLIENT, clientSecret: "env-secret", callbackUrl: "https://app.sitekeep.test/api/v1/integrations/autodesk/callback" },
    });
    const hash = await hashPassword("Sifre-1234567");
    const [admin] = await handle.db
      .insert(users)
      .values([
        { email: "admin@aps.test", name: "Admin", passwordHash: hash, isAdmin: true },
        { email: "uye@aps.test", name: "Üye", passwordHash: hash },
      ])
      .returning();
    adminId = admin!.id;
    cookie = await login("admin@aps.test");
    pid = (await call("POST", "/projects", { code: "APS", name: "APS test", template: "empty" })).json().id;
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    seen.length = 0;
    answer = () => json({ message: "unexpected" }, 500);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      const body = init?.body ? String(init.body) : "";
      seen.push({ url: url.toString(), headers, body });
      return answer(url, body);
    });
    await handle.db.delete(autodeskConnections);
    await handle.db.delete(notifications);
    await handle.db.delete(systemSettings).where(eq(systemSettings.key, "connect.autodesk.aps"));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe("lost sign-in (bug A)", () => {
    it("marks a connection of another APS app as needs_reauth without calling Autodesk, and notifies once", async () => {
      const c = await connection({ clientId: "old-app-client" });
      for (let i = 0; i < 3; i++) {
        const error = await validAccessToken(handle.db, key, c.id, { clientId: ENV_CLIENT, clientSecret: "env-secret" }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AutodeskReauthError);
        expect((error as AutodeskReauthError).reason).toBe("client_changed");
      }
      expect(seen).toHaveLength(0);
      const now = await row(c.id);
      expect(now).toMatchObject({ status: "needs_reauth", reauthReason: "client_changed", nextSyncAt: null });
      expect(now.lastError).toMatch(/Client ID/);
      const notices = await reauthNotices(adminId);
      expect(notices).toHaveLength(1);
      expect(notices[0]!.link).toBe(`/projects/${pid}/forma-esitleme`);
    });

    it("turns a refused refresh (401 invalid client) into needs_reauth and stops the automatic sync", async () => {
      answer = (url) => (url.pathname.endsWith("/token") ? json({ error: "invalid_client", error_description: "The client credentials are invalid." }, 401) : json({}, 500));
      const c = await connection();
      const error = await validAccessToken(handle.db, key, c.id, { clientId: ENV_CLIENT, clientSecret: "env-secret" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AutodeskReauthError);
      expect((await row(c.id))).toMatchObject({ status: "needs_reauth", reauthReason: "refresh_rejected" });
      expect((await row(c.id)).lastError).toContain("The client credentials are invalid.");
      // Not again: the token endpoint is asked once, the scheduler and a manual sync leave it alone.
      await validAccessToken(handle.db, key, c.id, { clientId: ENV_CLIENT, clientSecret: "env-secret" }).catch(() => undefined);
      expect(seen.filter((s) => s.url.endsWith("/token"))).toHaveLength(1);
      const queued: string[] = [];
      const fakeJobs = { enqueue: async (_k: string, p: { connectionId: string }) => (queued.push(p.connectionId), "j") } as unknown as JobQueue;
      const stop = startAutodeskScheduler(handle.db, fakeJobs, { everyMs: 60_000, clientId: async () => ENV_CLIENT });
      await new Promise((r) => setTimeout(r, 50));
      stop();
      expect(queued).toEqual([]);
      expect(await enqueueAutodeskSync(handle.db, fakeJobs, c.id, "manual")).toBeNull();
      expect((await call("POST", `/projects/${pid}/integrations/autodesk/${c.id}/sync`)).statusCode).toBe(409);
      expect(await reauthNotices(adminId)).toHaveLength(1);
    });

    it("an invalid_grant answer is a dead refresh too, a server error is not", async () => {
      answer = () => json({ error: "invalid_grant" }, 400);
      const dead = await connection();
      await validAccessToken(handle.db, key, dead.id, { clientId: ENV_CLIENT, clientSecret: "env-secret" }).catch(() => undefined);
      expect((await row(dead.id)).status).toBe("needs_reauth");
      answer = () => json({ error: "server_error" }, 503);
      const flaky = await connection();
      const error = await validAccessToken(handle.db, key, flaky.id, { clientId: ENV_CLIENT, clientSecret: "env-secret" }).catch((e: unknown) => e);
      expect(error).not.toBeInstanceOf(AutodeskReauthError);
      expect((await row(flaky.id)).status).toBe("ready");
    });

    it("the scheduler flags connections of an earlier app once, however often it ticks", async () => {
      const old = await connection({ clientId: "old-app-client" });
      const current = await connection();
      const queued: string[] = [];
      const fakeJobs = { enqueue: async (_k: string, p: { connectionId: string }) => (queued.push(p.connectionId), "j") } as unknown as JobQueue;
      for (let i = 0; i < 2; i++) {
        const stop = startAutodeskScheduler(handle.db, fakeJobs, { everyMs: 60_000, clientId: async () => ENV_CLIENT });
        await vi.waitFor(async () => expect((await row(old.id)).status).toBe("needs_reauth"));
        stop();
      }
      expect(await reauthNotices(adminId)).toHaveLength(1);
      expect(queued).not.toContain(old.id);
      expect(queued).toContain(current.id);
    });

    it("a needs_reauth run in the queue fails without calling Autodesk and is not retried", async () => {
      const c = await connection({ clientId: "old-app-client" });
      const run = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual");
      await jobs.drain();
      const [done] = await handle.db.select().from(integrationSyncRuns).where(eq(integrationSyncRuns.id, run!.id));
      expect(done!.status).toBe("failed");
      expect((await row(c.id)).status).toBe("needs_reauth");
      expect(seen).toHaveLength(0);
    });

    it("Yeniden bağlan signs in again on the same connection: state cleared, kinds, links and the sync kept", async () => {
      const c = await connection({ clientId: "old-app-client", status: "needs_reauth", reauthReason: "client_changed", syncKinds: ["issue"], nextSyncAt: null });
      await handle.db.insert(externalEntityLinks).values({ connectionId: c.id, kind: "issue", externalId: "i-1", nativeType: "issue", nativeId: c.id });
      const res = await call("POST", `/projects/${pid}/integrations/autodesk/${c.id}/reconnect`);
      expect(res.statusCode, res.body).toBe(200);
      const authorize = new URL(res.json().authorizeUrl);
      expect(authorize.searchParams.get("client_id")).toBe(ENV_CLIENT);
      expect(authorize.searchParams.get("redirect_uri")).toBe("https://app.sitekeep.test/api/v1/integrations/autodesk/callback");
      const stateCookie = res.cookies.find((k) => k.name === "cde_autodesk_oauth")!.value;
      const state = JSON.parse(decryptSecret(key, stateCookie)) as OAuthState;
      answer = () => json({ access_token: "a2", refresh_token: "r2", expires_in: 3600, scope: "data:read" });
      const back = await app.inject({
        method: "GET",
        url: `/api/v1/integrations/autodesk/callback?code=x&state=${state.nonce}`,
        headers: { cookie: `cde_autodesk_oauth=${stateCookie}` },
      });
      expect(back.headers.location).toBe(`/projects/${pid}/forma-esitleme?autodesk=reconnected`);
      const now = await row(c.id);
      expect(now).toMatchObject({ status: "ready", reauthReason: null, reauthNotifiedAt: null, clientId: ENV_CLIENT, enabled: true, syncKinds: ["issue"], authorizedBy: adminId });
      expect(now.nextSyncAt).toBeInstanceOf(Date);
      expect(decryptSecret(key, now.refreshTokenEnc!)).toBe("r2");
      expect(await handle.db.select().from(externalEntityLinks).where(eq(externalEntityLinks.connectionId, c.id))).toHaveLength(1);
      const audited = await handle.db.select().from(auditLog).where(eq(auditLog.action, "autodesk.reconnect_started"));
      expect(audited.at(-1)!.targetId).toBe(c.id);
    });

    it("the project page reports the state, the reason and whether the app matches", async () => {
      const c = await connection({ clientId: "old-app-client" });
      const res = (await call("GET", `/projects/${pid}/integrations/autodesk`)).json();
      expect(res).toMatchObject({ configured: true, clientId: ENV_CLIENT, defaultRegion: "US" });
      expect(res.connections.find((x: { id: string }) => x.id === c.id)).toMatchObject({ clientMatches: false, status: "ready", reauthReason: null });
    });
  });

  describe("APS app settings (item 4)", () => {
    it("is for system administrators only", async () => {
      const member = await login("uye@aps.test");
      for (const [method, url] of [["GET", "/admin/forma-sync"], ["PUT", "/admin/forma-sync/settings"], ["POST", "/admin/forma-sync/test"], ["DELETE", "/admin/forma-sync/settings"]] as const)
        expect((await call(method, url, method === "PUT" ? { clientId: NEW_CLIENT } : undefined, member)).statusCode).toBe(403);
    });

    it("shows the environment's app until one is saved; the saved one wins, its secret encrypted and never returned", async () => {
      const before = (await call("GET", "/admin/forma-sync")).json();
      expect(before.settings).toMatchObject({ source: "env", clientId: ENV_CLIENT, hasSecret: true, stored: false, callbackSource: "env" });
      expect(before.demo).toBeNull();

      const old = await connection();
      const saved = await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: "top-secret-value", defaultRegion: "EMEA" });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.body).not.toContain("top-secret-value");
      expect(saved.json()).toMatchObject({ reauthMarked: 1, settings: { source: "database", clientId: NEW_CLIENT, hasSecret: true, defaultRegion: "EMEA", env: { clientId: ENV_CLIENT } } });
      // Changing the Client ID: connections of the earlier app need a new sign-in (bug A).
      expect((await row(old.id))).toMatchObject({ status: "needs_reauth", reauthReason: "client_changed" });

      const [stored] = await handle.db.select().from(systemSettings).where(eq(systemSettings.key, "connect.autodesk.aps"));
      expect(JSON.stringify(stored!.value)).not.toContain("top-secret-value");
      expect(decryptSecret(key, (stored!.value as { clientSecretEnc: string }).clientSecretEnc)).toBe("top-secret-value");
      const view = await call("GET", "/admin/forma-sync");
      expect(view.body).not.toContain("top-secret-value");
      expect(view.body).not.toContain("clientSecretEnc");

      // Saved without a secret: the saved one stays.
      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, defaultRegion: "EMEA" });
      const [kept] = await handle.db.select().from(systemSettings).where(eq(systemSettings.key, "connect.autodesk.aps"));
      expect(decryptSecret(key, (kept!.value as { clientSecretEnc: string }).clientSecretEnc)).toBe("top-secret-value");

      // The sign-in uses the saved app now.
      const connect = await call("POST", `/projects/${pid}/integrations/autodesk/connect`, { externalProjectId: "b.new-acc", region: "EMEA" });
      expect(new URL(connect.json().authorizeUrl).searchParams.get("client_id")).toBe(NEW_CLIENT);
      expect(connect.json().connection).toMatchObject({ region: "EMEA", regionSource: "detected" });

      const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "autodesk.settings_updated"));
      expect(audits.length).toBeGreaterThan(0);
      expect(JSON.stringify(audits.map((a) => a.details))).not.toContain("top-secret-value");
      expect(audits[0]!.details).toMatchObject({ clientId: NEW_CLIENT, secret: "replaced", clientChanged: true });

      // Back to the environment.
      const cleared = (await call("DELETE", "/admin/forma-sync/settings")).json();
      expect(cleared.settings).toMatchObject({ source: "env", clientId: ENV_CLIENT, stored: false });
    });

    it("tests the app: its hubs, wrong credentials, no hubs, a public app", async () => {
      answer = (url) => {
        if (url.pathname.endsWith("/token")) return json({ access_token: "app", expires_in: 3600, scope: "data:read" });
        if (url.pathname === "/project/v1/hubs") return json({ data: [{ id: "b.h1", attributes: { name: "Natoyolu", region: "EMEA", extension: { type: "hubs:autodesk.bim360:Account" } } }] });
        if (url.pathname === "/project/v1/hubs/b.h1/projects") return json({ data: [{ id: "b.p1", attributes: { name: "Dikimevi" } }] });
        return json({}, 500);
      };
      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: "s1" });
      const ok = (await call("POST", "/admin/forma-sync/test")).json();
      expect(ok).toMatchObject({ ok: true, error: null, hubs: [{ id: "b.h1", name: "Natoyolu", region: "EMEA", projects: 1 }] });
      // The EMEA hub's projects were asked in its region.
      expect(seen.find((s) => s.url.includes("/hubs/b.h1/projects"))!.headers["x-ads-region"]).toBe("EMEA");
      expect(seen.find((s) => s.url.endsWith("/project/v1/hubs"))!.headers["x-ads-region"]).toBeUndefined();

      answer = (url) => (url.pathname.endsWith("/token") ? json({ error: "invalid_client", error_description: "The client credentials are invalid." }, 401) : json({}, 500));
      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: "s2" });
      expect((await call("POST", "/admin/forma-sync/test")).json().error).toMatchObject({ code: "invalid_credentials" });

      answer = (url) => (url.pathname.endsWith("/token") ? json({ access_token: "app3", expires_in: 3600, scope: "" }) : json({ data: [] }));
      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: "s3" });
      expect((await call("POST", "/admin/forma-sync/test")).json()).toMatchObject({ ok: false, error: { code: "no_hubs" } });

      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: null });
      expect((await call("POST", "/admin/forma-sync/test")).json().error).toMatchObject({ code: "public_client" });
      const tested = await handle.db.select().from(auditLog).where(eq(auditLog.action, "autodesk.settings_tested"));
      expect(tested.length).toBe(4);
    });
  });

  describe("Yönetim → Forma Eşitleme connections (bug B)", () => {
    it("lists nothing when no project is connected, and the real connections when there are", async () => {
      const empty = (await call("GET", "/admin/forma-sync")).json();
      expect(empty.connections).toEqual([]);
      expect(JSON.stringify(empty)).not.toContain("Örnek Metro Hattı");
      const c = await connection({ clientId: "old-app-client", status: "needs_reauth", reauthReason: "client_changed", lastError: "x", region: "EMEA", regionSource: "detected" });
      const list = (await call("GET", "/admin/forma-sync")).json().connections;
      expect(list).toEqual([
        expect.objectContaining({ id: c.id, projectCode: "APS", externalProjectName: c.externalProjectName, status: "needs_reauth", reauthReason: "client_changed", region: "EMEA", clientMatches: false, authorizedByName: "Admin" }),
      ]);
    });
  });

  describe("hub list and regions (items 2 and 3)", () => {
    it("merges the user's own hubs with the app's and names the accounts without the Custom Integration", async () => {
      await call("PUT", "/admin/forma-sync/settings", { clientId: NEW_CLIENT, clientSecret: "s1" });
      // "Hub'larımı listele": a sign-in only for listing.
      const browse = await call("POST", `/projects/${pid}/integrations/autodesk/browse`);
      const stateCookie = browse.cookies.find((k) => k.name === "cde_autodesk_oauth")!.value;
      const state = JSON.parse(decryptSecret(key, stateCookie)) as OAuthState;
      expect(state.purpose).toBe("browse");
      answer = () => json({ access_token: "user-token", expires_in: 3600, scope: "data:read" });
      const back = await app.inject({ method: "GET", url: `/api/v1/integrations/autodesk/callback?code=x&state=${state.nonce}`, headers: { cookie: `cde_autodesk_oauth=${stateCookie}` } });
      expect(back.headers.location).toBe(`/projects/${pid}/forma-esitleme?autodesk=browse`);
      expect(await handle.db.select().from(autodeskConnections)).toHaveLength(0);

      answer = (url, body) => {
        if (url.pathname.endsWith("/token")) return json({ access_token: body.includes("client_credentials") ? "app-token" : "x", expires_in: 3600, scope: "" });
        const user = seen.at(-1)!.headers.authorization === "Bearer user-token";
        const acc = { type: "hubs:autodesk.bim360:Account" };
        if (url.pathname === "/project/v1/hubs")
          return json({
            data: [
              { id: "b.h1", attributes: { name: "7Dimensions", region: "US", extension: acc } },
              ...(user ? [{ id: "b.h2", attributes: { name: "Natoyolu", region: "EMEA", extension: acc } }] : []),
            ],
          });
        if (url.pathname === "/project/v1/hubs/b.h1/projects") return json({ data: [{ id: "b.p1", attributes: { name: "Bina" } }] });
        if (url.pathname === "/project/v1/hubs/b.h2/projects") return json({ errors: [{ detail: "forbidden" }] }, 403);
        return json({}, 500);
      };
      const catalog = (await call("GET", `/projects/${pid}/integrations/autodesk/catalog`)).json();
      expect(catalog).toMatchObject({ available: true, clientId: NEW_CLIENT, app: { available: true }, user: { signedIn: true } });
      expect(catalog.hubs.map((h: { id: string; via: string[]; needsIntegration: boolean; region: string }) => [h.id, h.via, h.needsIntegration, h.region])).toEqual([
        ["b.h1", ["app", "user"], false, "US"],
        ["b.h2", ["user"], true, "EMEA"],
      ]);
      expect(seen.find((s) => s.url.includes("/hubs/b.h2/projects"))!.headers["x-ads-region"]).toBe("EMEA");
    });

    it("sends the connection's region on Data Management calls, and a region chosen by hand wins over detection", async () => {
      const c = await connection({ externalHubId: "b.h2", externalProjectId: "b.p2", tokenExpiresAt: new Date(Date.now() + 3600_000) });
      answer = (url) => {
        if (url.pathname === "/project/v1/hubs") return json({ data: [{ id: "b.h2", attributes: { name: "Natoyolu", region: "EMEA" } }] });
        if (url.pathname.endsWith("/topFolders")) return json({ data: [{ type: "folders", id: "urn:top", attributes: { displayName: "Project Files" } }] });
        return json({}, 500);
      };
      const res = await call("GET", `/projects/${pid}/integrations/autodesk/${c.id}/docs`);
      expect(res.statusCode, res.body).toBe(200);
      expect(seen.find((s) => s.url.endsWith("/topFolders"))!.headers["x-ads-region"]).toBe("EMEA");
      expect(await row(c.id)).toMatchObject({ region: "EMEA", regionSource: "detected" });

      const patched = await call("PATCH", `/projects/${pid}/integrations/autodesk/${c.id}`, { region: "AUS" });
      expect(patched.json()).toMatchObject({ region: "AUS", regionSource: "manual" });
      seen.length = 0;
      await call("GET", `/projects/${pid}/integrations/autodesk/${c.id}/docs`);
      expect(seen.find((s) => s.url.endsWith("/topFolders"))!.headers["x-ads-region"]).toBe("AUS");
      expect(seen.some((s) => s.url.endsWith("/project/v1/hubs"))).toBe(false);
    });

    it("a lost sign-in closes the Autodesk Docs browser with the reason", async () => {
      const c = await connection({ status: "needs_reauth", reauthReason: "refresh_rejected" });
      const res = await call("GET", `/projects/${pid}/integrations/autodesk/${c.id}/docs`);
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toMatch(/Autodesk/);
      expect(seen).toHaveLength(0);
    });
  });
});
