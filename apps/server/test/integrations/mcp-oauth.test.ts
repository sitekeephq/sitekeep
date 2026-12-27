/**
 * The hosted MCP endpoint as an OAuth protected resource (Claude custom connectors on claude.ai and
 * the mobile apps; MCP authorization 2025-06-18): discovery (RFC 8414, RFC 9728), dynamic client
 * registration (RFC 7591), resource indicators (RFC 8707), PKCE, refresh, and /mcp with OAuth and
 * API tokens. See docs/features/AI_PROVIDERS.md "Connect Claude (claude.ai / mobile)".
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, oauthClients, tokens, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { registrationRedirectProblem } from "../../src/oauth/register.js";
import { hasAi, moduleAtLeast } from "../helpers/modules.js";

/** OAuth on /mcp needs the AI module (the endpoint) at 0.7.0 or later. */
const hasMcpOAuth = hasAi && moduleAtLeast("ai", "0.7.0");

const PW = "Sifre-1234567";
// The public address (CDE_PUBLIC_URL): every advertised URL is built from it, never from the Host header.
const ORIGIN = "https://cde.example.test";
const MCP_URL = `${ORIGIN}/mcp`;
const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
const CLAUDE_COM_CB = "https://claude.com/api/mcp/auth_callback";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-mcp-oauth-"));
  // A built web app, so unknown paths would fall back to index.html.
  const webDist = path.join(dataDir, "web");
  mkdirSync(webDist, { recursive: true });
  writeFileSync(path.join(webDist, "index.html"), "<!doctype html><html><body><div id=\"root\"></div></body></html>");
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({
    db: handle.db,
    storage,
    jobs: new JobQueue(handle.db, storage),
    webDist,
    // Client addresses from X-Forwarded-For (the registration limit counts per address).
    trustProxy: true,
    oauth: { publicUrl: ORIGIN, authUrl: null, tokenUrl: null, apis: [], tokenFailureLimit: 10_000, registrationLimit: 20 },
  });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---- Helpers ----------------------------------------------------------------------------------------

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

function api(auth: { cookie: string } | { bearer: string }) {
  const headers = "cookie" in auth ? { cookie: auth.cookie } : { authorization: `Bearer ${auth.bearer}` };
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p: unknown = {}) => call("POST", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    del: (u: string) => call("DELETE", u),
  };
}

async function getJson(url: string, headers: Record<string, string> = {}) {
  const res = await app.inject({ url, headers });
  return { status: res.statusCode, type: String(res.headers["content-type"] ?? ""), headers: res.headers, body: res.body.startsWith("{") ? res.json() : res.body };
}

async function register(body: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: "POST", url: "/oauth2/register", headers: { "content-type": "application/json", ...headers }, payload: JSON.stringify(body) });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** Browser part: authorize (signed in), consent when asked; the redirect with code or error. */
async function authorize(cookie: string, params: Record<string, string>): Promise<URL> {
  const a = await app.inject({ url: `/oauth2/authorize?${new URLSearchParams(params)}`, headers: { cookie } });
  expect(a.statusCode, a.body).toBe(302);
  let target = a.headers.location as string;
  if (target.startsWith("/oauth/consent?")) {
    const query = target.slice("/oauth/consent?".length);
    // The consent page shows who asks for what.
    const info = await api({ cookie }).get(`/oauth/authorize-info?${query}`);
    expect(info.status, JSON.stringify(info.body)).toBe(200);
    lastConsent = info.body;
    const decided = await api({ cookie }).post("/oauth/consent", { params: Object.fromEntries(new URLSearchParams(query)), approve: true });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    target = decided.body.redirectTo;
  }
  return new URL(target);
}
let lastConsent: { client: { name: string; dynamic: boolean }; scopes: string[] } | null = null;

async function token(params: Record<string, string>) {
  const res = await app.inject({
    method: "POST",
    url: "/oauth2/token",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(params).toString(),
  });
  return { status: res.statusCode, body: res.json() };
}

let rpcId = 0;
async function mcp(bearer: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    payload: { jsonrpc: "2.0", id: ++rpcId, method, params },
  });
  let body: any = null;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body, headers: res.headers };
}

const toolNames = (r: { body: any }): string[] => r.body.result.tools.map((t: { name: string }) => t.name);

// ---- Discovery ----------------------------------------------------------------------------------------

describe("OAuth discovery for MCP clients", () => {
  it("serves authorization server metadata (RFC 8414) from the public address", async () => {
    const res = await getJson("/.well-known/oauth-authorization-server", { host: "evil.example", "x-forwarded-host": "evil.example" });
    expect(res.status).toBe(200);
    expect(res.type).toContain("application/json");
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.body).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth2/authorize`,
      token_endpoint: `${ORIGIN}/oauth2/token`,
      revocation_endpoint: `${ORIGIN}/oauth2/revoke`,
      registration_endpoint: `${ORIGIN}/oauth2/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
    });
    expect(res.body.token_endpoint_auth_methods_supported).toContain("none");
    expect(res.body.scopes_supported).toEqual(expect.arrayContaining(["mcp:read", "mcp:write", "read", "write", "bcf"]));
    expect(JSON.stringify(res.body)).not.toContain("evil.example");
  });

  it("serves protected resource metadata (RFC 9728) for /mcp and for the whole server", async () => {
    const mcpDoc = await getJson("/.well-known/oauth-protected-resource/mcp");
    expect(mcpDoc.status).toBe(200);
    expect(mcpDoc.body).toEqual({
      resource: MCP_URL,
      authorization_servers: [ORIGIN],
      scopes_supported: ["mcp:read", "mcp:write"],
      bearer_methods_supported: ["header"],
      resource_name: "SiteKeep",
    });
    const root = await getJson("/.well-known/oauth-protected-resource");
    expect(root.status).toBe(200);
    expect(root.body).toMatchObject({ resource: ORIGIN, authorization_servers: [ORIGIN], scopes_supported: ["mcp:read", "mcp:write"] });
    const pre = await app.inject({ method: "OPTIONS", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("*");
  });

  it("answers other /.well-known paths with a JSON 404, not the web app; security.txt stays", async () => {
    for (const url of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server/mcp", "/.well-known/x"]) {
      const res = await getJson(url);
      expect(res.status, url).toBe(404);
      expect(res.type, url).toContain("application/json");
      expect(res.body.error).toBe("not_found");
    }
    const post = await app.inject({ method: "POST", url: "/.well-known/nothing", payload: {} });
    expect(post.statusCode).toBe(404);
    expect(String(post.headers["content-type"])).toContain("application/json");
    const txt = await app.inject({ url: "/.well-known/security.txt" });
    expect(txt.statusCode).toBe(200);
    expect(String(txt.headers["content-type"])).toContain("text/plain");
    expect(txt.body).toContain("Contact:");
    // The web app still answers its own paths.
    expect((await app.inject({ url: "/projects" })).body).toContain('<div id="root">');
  });
});

// ---- Dynamic client registration ----------------------------------------------------------------------

describe("Dynamic client registration (RFC 7591)", () => {
  it("registers Claude as a public client (claude.ai and claude.com callbacks)", async () => {
    const res = await register({
      client_name: "Claude",
      redirect_uris: [CLAUDE_CB, CLAUDE_COM_CB],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "mcp:read mcp:write",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({
      client_name: "Claude",
      redirect_uris: [CLAUDE_CB, CLAUDE_COM_CB],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "mcp:read mcp:write",
    });
    expect(res.body.client_id).toMatch(/^mcp-[0-9a-f]{24}$/);
    expect(res.body.client_secret).toBeUndefined();
    expect(typeof res.body.client_id_issued_at).toBe("number");
    const [row] = await handle.db.select().from(oauthClients).where(eq(oauthClients.clientId, res.body.client_id));
    expect(row).toMatchObject({ type: "public", dynamic: true, enabled: true, secretHash: null, scopes: ["mcp:read", "mcp:write"], createdBy: null });
    const audited = await handle.db.select().from(auditLog).where(eq(auditLog.action, "oauth.client_registered"));
    expect(audited.some((a) => a.targetId === row!.id)).toBe(true);
  });

  it("defaults to the MCP scopes and a generic name, and drops other scopes", async () => {
    const res = await register({ redirect_uris: ["http://127.0.0.1:33418/callback"], scope: "openid write mcp:read" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ client_name: "MCP Client", scope: "mcp:read" });
    const bare = await register({ redirect_uris: ["http://localhost/cb"] });
    expect(bare.body.scope).toBe("mcp:read mcp:write");
  });

  it("refuses unsafe redirect URIs and confidential or unsupported metadata", async () => {
    const bad = [
      { redirect_uris: ["http://claude.ai/api/mcp/auth_callback"] },
      { redirect_uris: ["com.example.app:/callback"] },
      { redirect_uris: ["javascript:alert(1)"] },
      { redirect_uris: ["https://claude.ai/cb#frag"] },
      { redirect_uris: ["https://user:pw@claude.ai/cb"] },
      { redirect_uris: ["not a url"] },
      { redirect_uris: [] },
      {},
    ];
    for (const body of bad) {
      const res = await register(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error, JSON.stringify(body)).toBe("invalid_redirect_uri");
    }
    for (const body of [
      { redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: "client_secret_basic" },
      { redirect_uris: [CLAUDE_CB], grant_types: ["client_credentials"] },
      { redirect_uris: [CLAUDE_CB], response_types: ["token"] },
    ]) {
      const res = await register(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toBe("invalid_client_metadata");
    }
    expect(registrationRedirectProblem("https://claude.com/api/mcp/auth_callback")).toBeNull();
    expect(registrationRedirectProblem("http://[::1]:8080/cb")).toBeNull();
    expect(registrationRedirectProblem("http://10.0.0.5/cb")).not.toBeNull();
  });

  it("is governed by integrations.mcp.allowClientRegistration (on by default)", async () => {
    const admin = api({ cookie: await login("admin@7d.test") });
    expect((await admin.get("/admin/settings")).body.mcp.allowClientRegistration).toBe(true);
    expect((await admin.put("/admin/settings/mcp", { allowClientRegistration: false })).status).toBe(200);
    const off = await register({ redirect_uris: [CLAUDE_CB] });
    expect(off.status).toBe(403);
    expect(off.body.error).toBe("access_denied");
    expect((await getJson("/.well-known/oauth-authorization-server")).body.registration_endpoint).toBeUndefined();
    await admin.put("/admin/settings/mcp", { allowClientRegistration: true });
    expect((await getJson("/.well-known/oauth-authorization-server")).body.registration_endpoint).toBe(`${ORIGIN}/oauth2/register`);
  });

  it("limits registrations per client address", async () => {
    // registrationLimit: 20 in this app; every attempt counts, also refused ones.
    const from = { "x-forwarded-for": "203.0.113.9" };
    for (let i = 0; i < 19; i++) expect((await register({ redirect_uris: [CLAUDE_CB] }, from)).status).toBe(201);
    expect((await register({ redirect_uris: ["http://evil.example/cb"] }, from)).status).toBe(400);
    const last = await register({ redirect_uris: [CLAUDE_CB] }, from);
    expect(last.status).toBe(429);
    expect(last.body.error).toBe("temporarily_unavailable");
    expect(Number(last.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("lists self-registered clients for administrators, who can disable and delete them", async () => {
    const admin = api({ cookie: await login("admin@7d.test") });
    const list = await admin.get("/admin/oauth-clients");
    const claude = list.body.clients.find((c: any) => c.name === "Claude");
    expect(claude).toMatchObject({ dynamic: true, type: "public", scopes: ["mcp:read", "mcp:write"] });
    expect(list.body.clients.every((c: any) => typeof c.dynamic === "boolean")).toBe(true);
    const extra = list.body.clients.find((c: any) => c.name === "MCP Client");
    expect((await admin.patch(`/admin/oauth-clients/${extra.id}`, { enabled: false })).body.enabled).toBe(false);
    expect((await admin.del(`/admin/oauth-clients/${extra.id}`)).status).toBe(200);
  });
});

// ---- Authorization, tokens and /mcp -------------------------------------------------------------------

describe("Claude connector flow: authorize → token → refresh → /mcp", () => {
  let aliceCookie: string;
  let admin: ReturnType<typeof api>;
  let clientId: string;
  let accessToken: string;
  let refreshToken: string;
  let projectId: string;

  it("sets up a user, a project and a registered client", async () => {
    admin = api({ cookie: await login("admin@7d.test") });
    await admin.post("/users", { email: "alice@7d.test", name: "Alice", password: PW });
    const p = await admin.post("/projects", { code: "MCP1", name: "MCP Projesi" });
    projectId = p.body.id;
    await admin.post(`/projects/${projectId}/members`, { email: "alice@7d.test", isProjectAdmin: true });
    aliceCookie = await login("alice@7d.test");
    const reg = await register({ client_name: "Claude", redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: "none" }, { "x-forwarded-for": "198.51.100.1" });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    clientId = reg.body.client_id;
  });

  it.skipIf(!hasAi)("sends unauthenticated MCP clients to the protected resource metadata", async () => {
    const res = await mcp(null, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "0" } });
    expect(res.status).toBe(401);
    if (hasMcpOAuth) {
      expect(res.headers["www-authenticate"]).toBe(`Bearer realm="SiteKeep", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
      const bad = await mcp("not-a-token", "tools/list");
      expect(bad.status).toBe(401);
      expect(bad.headers["www-authenticate"]).toContain('error="invalid_token"');
    }
  });

  it("requires PKCE and a known resource", async () => {
    const noPkce = await authorize(aliceCookie, { client_id: clientId, redirect_uri: CLAUDE_CB, response_type: "code", state: "s1" });
    expect(noPkce.searchParams.get("error")).toBe("invalid_request");
    const { challenge } = pkce();
    const wrong = await authorize(aliceCookie, {
      client_id: clientId,
      redirect_uri: CLAUDE_CB,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s2",
      resource: "https://other.example/mcp",
    });
    expect(wrong.searchParams.get("error")).toBe("invalid_target");
    expect(wrong.searchParams.get("state")).toBe("s2");
    // An unregistered redirect URI is never redirected to.
    const page = await app.inject({
      url: `/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: "https://attacker.example/cb", response_type: "code", code_challenge: challenge, code_challenge_method: "S256" })}`,
      headers: { cookie: aliceCookie },
    });
    expect(page.statusCode).toBe(400);
  });

  it("signs in through the normal login page first", async () => {
    const { challenge } = pkce();
    const params = { client_id: clientId, redirect_uri: CLAUDE_CB, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: MCP_URL };
    const res = await app.inject({ url: `/oauth2/authorize?${new URLSearchParams(params)}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(/^\/login\?next=%2Foauth2%2Fauthorize/);
  });

  it("issues MCP-only tokens bound to /mcp; write is narrowed to read while write tokens are off", async () => {
    const { verifier, challenge } = pkce();
    const back = await authorize(aliceCookie, {
      client_id: clientId,
      redirect_uri: CLAUDE_CB,
      response_type: "code",
      // What Claude asks for: the scopes from the metadata, plus ones the server does not know.
      scope: "mcp:read mcp:write offline_access",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "claude-state",
      resource: MCP_URL,
    });
    expect(`${back.origin}${back.pathname}`).toBe(CLAUDE_CB);
    expect(back.searchParams.get("state")).toBe("claude-state");
    // The consent page named the self-registered client and only what it will get.
    expect(lastConsent).toMatchObject({ client: { name: "Claude", dynamic: true }, scopes: ["mcp:read"] });

    // Wrong verifier, then a resource that differs from the grant: refused.
    const code = back.searchParams.get("code")!;
    const t = await token({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: CLAUDE_CB, code_verifier: verifier, resource: MCP_URL });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body).toMatchObject({ token_type: "Bearer", scope: "mcp:read" });
    expect(t.body.refresh_token).toBeTruthy();
    accessToken = t.body.access_token;
    refreshToken = t.body.refresh_token;
    const [row] = await handle.db.select().from(tokens).where(eq(tokens.kind, "oauth"));
    expect(row).toMatchObject({ oauthScopes: ["mcp:read"], oauthResource: MCP_URL, scope: "read" });

    // The token cannot call the REST API directly: it is for /mcp only.
    const direct = await api({ bearer: accessToken }).get("/projects");
    expect(direct.status).toBe(403);
    expect(direct.body.message).toContain("MCP");
  });

  it("checks the verifier and the resource at the token endpoint", async () => {
    const { verifier, challenge } = pkce();
    const base = { client_id: clientId, redirect_uri: CLAUDE_CB, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: MCP_URL };
    const c1 = (await authorize(aliceCookie, base)).searchParams.get("code")!;
    expect((await token({ grant_type: "authorization_code", client_id: clientId, code: c1, redirect_uri: CLAUDE_CB, code_verifier: pkce().verifier })).body.error).toBe("invalid_grant");
    const c2 = (await authorize(aliceCookie, base)).searchParams.get("code")!;
    const other = await token({ grant_type: "authorization_code", client_id: clientId, code: c2, redirect_uri: CLAUDE_CB, code_verifier: verifier, resource: ORIGIN });
    expect(other.body.error).toBe("invalid_target");
  });

  it.skipIf(!hasMcpOAuth)("serves initialize and tools/list over /mcp with the OAuth token (read tools only)", async () => {
    const init = await mcp(accessToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } });
    expect(init.status, JSON.stringify(init.body)).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("SiteKeep");
    const list = await mcp(accessToken, "tools/list");
    const names = toolNames(list);
    expect(names).toContain("cde_projects_list");
    expect(names).not.toContain("cde_folder_create");
    // Tool calls run as Alice, through the in-process bridge.
    const res = await mcp(accessToken, "tools/call", { name: "cde_projects_list", arguments: {} });
    expect(res.body.result.isError, res.body.result.content?.[0]?.text).toBeFalsy();
    expect(JSON.parse(res.body.result.content[0].text).map((p: { code: string }) => p.code)).toEqual(["MCP1"]);
    const audited = await handle.db.select().from(auditLog).where(eq(auditLog.action, "mcp.tool"));
    expect(audited.some((a) => (a.details as { tool: string }).tool === "cde_projects_list")).toBe(true);
  });

  it("refreshes with rotation; the refreshed token keeps the resource and scope", async () => {
    const r = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: MCP_URL });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.scope).toBe("mcp:read");
    expect(r.body.refresh_token).not.toBe(refreshToken);
    const old = refreshToken;
    accessToken = r.body.access_token;
    refreshToken = r.body.refresh_token;
    if (hasMcpOAuth) expect((await mcp(accessToken, "tools/list")).status).toBe(200);
    // A refresh asking for another resource is refused; reusing the old refresh token revokes the family.
    expect((await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: ORIGIN })).body.error).toBe("invalid_target");
    expect((await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: old })).body.error).toBe("invalid_grant");
    if (hasMcpOAuth) expect((await mcp(accessToken, "tools/list")).status).toBe(401);
  });

  it.skipIf(!hasMcpOAuth)("gives write tools for mcp:write while the administrator allows write tokens", async () => {
    await admin.put("/admin/settings/mcp", { allowWriteTokens: true });
    const { verifier, challenge } = pkce();
    const back = await authorize(aliceCookie, {
      client_id: clientId,
      redirect_uri: CLAUDE_CB,
      response_type: "code",
      scope: "mcp:read mcp:write",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_URL,
    });
    // The earlier consent covered only mcp:read: the consent page asks again.
    expect(lastConsent!.scopes).toEqual(["mcp:read", "mcp:write"]);
    const t = await token({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: CLAUDE_CB, code_verifier: verifier });
    expect(t.body.scope).toBe("mcp:read mcp:write");
    const write = t.body.access_token as string;
    expect(toolNames(await mcp(write, "tools/list"))).toContain("cde_folder_create");
    const p = (await api({ cookie: aliceCookie }).get(`/projects/${projectId}`)).body;
    const created = await mcp(write, "tools/call", { name: "cde_folder_create", arguments: { projectId, parentId: p.rootFolderId, name: "Claude klasörü" } });
    expect(created.body.result.isError, created.body.result.content?.[0]?.text).toBeFalsy();
    // Still no direct REST access, not even for writes.
    expect((await api({ bearer: write }).post(`/projects/${projectId}/folders`, { parentId: p.rootFolderId, name: "X" })).status).toBe(403);
    // Write tokens turned off: the same token is read-only over MCP.
    await admin.put("/admin/settings/mcp", { allowWriteTokens: false });
    expect(toolNames(await mcp(write, "tools/list"))).not.toContain("cde_folder_create");
  });

  it.skipIf(!hasMcpOAuth)("refuses OAuth tokens without an MCP scope with 403 insufficient_scope", async () => {
    // An OpenCDE-style client registered by the administrator, with plain read access.
    const created = await admin.post("/admin/oauth-clients", { name: "Viewer", type: "public", redirectUris: ["http://127.0.0.1/cb"], scopes: ["read"] });
    const { verifier, challenge } = pkce();
    const back = await authorize(aliceCookie, { client_id: created.body.client.clientId, redirect_uri: "http://127.0.0.1/cb", response_type: "code", code_challenge: challenge, code_challenge_method: "S256" });
    const t = await token({ grant_type: "authorization_code", client_id: created.body.client.clientId, code: back.searchParams.get("code")!, redirect_uri: "http://127.0.0.1/cb", code_verifier: verifier });
    expect(t.status).toBe(200);
    const res = await mcp(t.body.access_token, "tools/list");
    expect(res.status).toBe(403);
    expect(res.headers["www-authenticate"]).toContain('error="insufficient_scope"');
    expect(res.headers["www-authenticate"]).toContain('scope="mcp:read mcp:write"');
    // That token keeps its REST access.
    expect((await api({ bearer: t.body.access_token }).get("/projects")).status).toBe(200);
    // The MCP resource cannot be asked for with non-MCP scopes.
    const mcpOnly = await authorize(aliceCookie, {
      client_id: created.body.client.clientId,
      redirect_uri: "http://127.0.0.1/cb",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_URL,
    });
    expect(mcpOnly.searchParams.get("error")).toBe("invalid_scope");
  });

  it.skipIf(!hasMcpOAuth)("keeps personal API tokens working on /mcp", async () => {
    await admin.put("/admin/settings/mcp", { tokenCreators: "everyone" });
    const created = await api({ cookie: aliceCookie }).post("/auth/tokens", { name: "Voxel" });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const apiToken = created.body.token as string;
    const init = await mcp(apiToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "voxel", version: "1" } });
    expect(init.status).toBe(200);
    expect(toolNames(await mcp(apiToken, "tools/list"))).toContain("cde_projects_list");
    const res = await mcp(apiToken, "tools/call", { name: "cde_projects_list", arguments: {} });
    expect(res.body.result.isError).toBeFalsy();
    // And the REST API directly, as before.
    expect((await api({ bearer: apiToken }).get("/projects")).status).toBe(200);
  });

  it("shows the connection under My Account → Connected Applications, where it can be removed", async () => {
    const me = api({ cookie: aliceCookie });
    const apps = (await me.get("/auth/oauth-apps")).body;
    const claude = apps.find((a: any) => a.clientId === clientId);
    // mcp:write was approved in the write step (AI module only).
    expect(claude).toMatchObject({ name: "Claude", scopes: hasMcpOAuth ? ["mcp:read", "mcp:write"] : ["mcp:read"] });
    expect((await me.del(`/auth/oauth-apps/${claude.id}`)).status).toBe(200);
    expect((await me.get("/auth/oauth-apps")).body.find((a: any) => a.clientId === clientId)).toBeUndefined();
  });
});
