// A local SiteKeep for testing the AEC Pilot (C#) client against: OpenCDE Documents with the built-in
// AEC Pilot OAuth client, headless upload and metadata (docs/features/OPENCDE.md §3b, §7a).
//
//   npm run e2e:aecpilot -w @sitekeep/server          (or: node apps/server/scripts/aecpilot-e2e-server.mjs)
//
// Starts the server on 127.0.0.1 (embedded PGlite database in a fresh temporary DATA_DIR, Community: no
// modules), seeds a test user, a project with a folder that has a naming standard and an attribute, approves
// the built-in client once for the user (so /oauth2/authorize answers with a code at once) and prints the base
// URL, credentials and ids (also written as JSON to <DATA_DIR>/aecpilot-e2e.json). Ctrl+C stops it.
//
// Environment: PORT (default 8790), DATA_DIR (default: a new temporary folder), AECPILOT_E2E_KEEP=1 keeps an
// existing DATA_DIR's data (seeding is skipped when the project exists), SITEKEEP_MODULES (default "": none).
// The web app (sign-in and consent pages, the browser upload page) is served when apps/web/dist exists
// (`npm run build -w @sitekeep/web`); the headless flow needs no browser.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const repo = path.resolve(serverDir, "../..");
const port = Number(process.env.PORT ?? 8790);
const base = `http://127.0.0.1:${port}`;
const dataDir = path.resolve(process.env.DATA_DIR ?? mkdtempSync(path.join(os.tmpdir(), "sitekeep-aecpilot-e2e-")));
const ADMIN = { email: "admin@aecpilot.test", password: "Kule-Vinc-Beton-91" };
const PILOT = { email: "pilot@aecpilot.test", name: "Pilot Tester", password: "Cati-Kiris-Kolon-47" };
const CLIENT_ID = "sitekeep-aecpilot";

// The packages the server imports from source must be built once (shared, cde-tools, sdk shims).
for (const [pkg, out] of [
  ["@sitekeep/shared", "packages/shared/dist/index.js"],
  ["@sitekeep/cde-tools", "packages/cde-tools/dist/index.js"],
]) {
  if (existsSync(path.join(repo, out))) continue;
  console.log(`building ${pkg} …`);
  const r = spawnSync("npm", ["run", "build", "-w", pkg], { cwd: repo, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const env = {
  ...process.env,
  PORT: String(port),
  HOST: "127.0.0.1",
  DATA_DIR: dataDir,
  ADMIN_EMAIL: ADMIN.email,
  ADMIN_PASSWORD: ADMIN.password,
  ADMIN_MUST_CHANGE_PASSWORD: "0",
  SITEKEEP_MODULES: process.env.SITEKEEP_MODULES ?? "",
  CDE_PUBLIC_URL: base,
  NODE_ENV: "development",
};
const tsx = path.join(repo, "node_modules/.bin/tsx");
const child = spawn(tsx, ["src/index.ts"], { cwd: serverDir, env, stdio: ["ignore", "pipe", "pipe"] });
const logFile = path.join(dataDir, "server.log");
let log = "";
const keep = (chunk) => {
  log += chunk;
  if (log.length > 200_000) log = log.slice(-100_000);
};
child.stdout.on("data", keep);
child.stderr.on("data", keep);
const stop = () => {
  child.kill("SIGTERM");
  writeFileSync(logFile, log);
};
process.on("SIGINT", () => {
  stop();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stop();
  process.exit(0);
});
child.on("exit", (code) => {
  writeFileSync(logFile, log);
  console.error(`server stopped (${code}); log: ${logFile}`);
  process.exit(code ?? 1);
});

// ---- HTTP helpers -------------------------------------------------------------------------------------

async function call(method, url, { cookie, bearer, json, manual } = {}) {
  const res = await fetch(url.startsWith("http") ? url : `${base}${url}`, {
    method,
    redirect: manual ? "manual" : "follow",
    headers: { ...(cookie && { cookie }), ...(bearer && { authorization: `Bearer ${bearer}` }), ...(json !== undefined && { "content-type": "application/json" }) },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  const session = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("cde_session="));
  return { status: res.status, body, location: res.headers.get("location"), cookie: session ? session.split(";")[0] : null };
}

function must(r, what) {
  if (r.status >= 300 && r.status !== 302) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function login(email, password) {
  const r = await call("POST", "/api/v1/auth/login", { json: { email, password } });
  must(r, `sign-in ${email}`);
  return r.cookie;
}

// ---- Wait, seed, print --------------------------------------------------------------------------------

const started = Date.now();
for (;;) {
  try {
    const r = await fetch(`${base}/api/v1/health`);
    if (r.ok) break;
  } catch {
    // not up yet
  }
  if (Date.now() - started > 180_000) {
    console.error(`the server did not start in 3 minutes; log:\n${log.slice(-4000)}`);
    stop();
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}

const admin = await login(ADMIN.email, ADMIN.password);
let project = (must(await call("GET", "/api/v1/projects", { cookie: admin }), "projects") ?? []).find((p) => p.code === "AECP");
const ids = {};
if (!project) {
  must(await call("POST", "/api/v1/users", { cookie: admin, json: { email: PILOT.email, name: PILOT.name, password: PILOT.password } }), "user");
  project = must(await call("POST", "/api/v1/projects", { cookie: admin, json: { code: "AECP", name: "AEC Pilot E2E" } }), "project");
}
const pilotId = (must(await call("GET", "/api/v1/users", { cookie: admin }), "users") ?? []).find((u) => u.email === PILOT.email)?.id;
const root = must(await call("GET", `/api/v1/projects/${project.id}/folders/${project.rootFolderId}/contents`, { cookie: admin }), "root");
const wip = root.folders[0];
const shared = root.folders[1];
const wipContents = must(await call("GET", `/api/v1/projects/${project.id}/folders/${wip.id}/contents`, { cookie: admin }), "wip");
let models = wipContents.folders.find((f) => f.name === "Modeller");
if (!models) {
  models = must(await call("POST", `/api/v1/projects/${project.id}/folders`, { cookie: admin, json: { parentId: wip.id, name: "Modeller" } }), "folder");
  must(await call("POST", `/api/v1/projects/${project.id}/members`, { cookie: admin, json: { email: PILOT.email } }), "member");
  must(
    await call("PUT", `/api/v1/projects/${project.id}/folders/${models.id}/permissions`, { cookie: admin, json: { entries: [{ subjectType: "user", subjectId: pilotId, level: "edit" }] } }),
    "permissions",
  );
  must(
    await call("PUT", `/api/v1/projects/${project.id}/folders/${shared.id}/permissions`, { cookie: admin, json: { entries: [{ subjectType: "user", subjectId: pilotId, level: "view" }] } }),
    "permissions shared",
  );
  const std = must(
    await call("POST", `/api/v1/projects/${project.id}/naming-standards`, {
      cookie: admin,
      json: {
        name: "AECP",
        delimiter: "-",
        fields: [
          { name: "Proje", type: "list", values: [{ code: "AECP" }] },
          { name: "Rol", type: "list", values: [{ code: "A" }, { code: "S" }, { code: "M" }] },
          { name: "Numara", type: "number", digits: 4 },
        ],
      },
    }),
    "naming standard",
  );
  must(await call("PATCH", `/api/v1/projects/${project.id}/folders/${models.id}`, { cookie: admin, json: { namingStandardId: std.id } }), "standard on folder");
  const def = must(
    await call("POST", `/api/v1/projects/${project.id}/attribute-definitions`, { cookie: admin, json: { name: "Disiplin", type: "list", options: ["Mimari", "Statik", "Mekanik"], required: false } }),
    "attribute",
  );
  must(await call("PUT", `/api/v1/projects/${project.id}/folders/${models.id}/attribute-bindings`, { cookie: admin, json: { definitionIds: [def.id] } }), "binding");
}
ids.projectId = project.id;
ids.modelsFolderId = models.id;
ids.sharedFolderId = shared.id;

// Approve the built-in client once for the test user: /oauth2/authorize then answers with a code at once.
const pilot = await login(PILOT.email, PILOT.password);
const verifier = randomBytes(32).toString("base64url");
const q = new URLSearchParams({
  response_type: "code",
  client_id: CLIENT_ID,
  redirect_uri: "http://127.0.0.1:1/aecpilot/opencde/oauth",
  scope: "documents read",
  state: "seed",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  code_challenge_method: "S256",
});
const auth = await call("GET", `/oauth2/authorize?${q}`, { cookie: pilot, manual: true });
if (auth.location?.startsWith("/oauth/consent?")) {
  must(
    await call("POST", "/api/v1/oauth/consent", { cookie: pilot, json: { params: Object.fromEntries(new URL(auth.location, base).searchParams), approve: true } }),
    "consent",
  );
}

const summary = {
  baseUrl: base,
  foundationVersions: `${base}/foundation/versions`,
  documentsApi: `${base}/documents/1.0`,
  oauth: { clientId: CLIENT_ID, authorize: `${base}/oauth2/authorize`, token: `${base}/oauth2/token`, redirect: "http://127.0.0.1:<any port>/aecpilot/opencde/oauth", scope: "documents read" },
  user: PILOT,
  admin: ADMIN,
  ...ids,
  namingExample: "AECP-S-0001.ifc",
  attributes: { Disiplin: ["Mimari", "Statik", "Mekanik"] },
  dataDir,
  log: logFile,
};
writeFileSync(path.join(dataDir, "aecpilot-e2e.json"), JSON.stringify(summary, null, 2));
console.log(`
SiteKeep for AEC Pilot E2E is running at ${base}
  user           ${PILOT.email} / ${PILOT.password}   (admin: ${ADMIN.email} / ${ADMIN.password})
  OAuth client   ${CLIENT_ID} (built-in, public, PKCE S256, scope "documents read"), already approved for the user
  project        AECP  ${ids.projectId}
  target folder  01-WIP / Modeller  ${ids.modelsFolderId}   (naming AECP-{A|S|M}-NNNN, attribute Disiplin)
  no-upload dir  Shared  ${ids.sharedFolderId}   (the user may only view: headless upload → 403)
  summary JSON   ${path.join(dataDir, "aecpilot-e2e.json")}

Without a browser: sign in → cookie → authorize (302 to the loopback address with ?code=):
  curl -s -c jar -H 'content-type: application/json' -d '{"email":"${PILOT.email}","password":"${PILOT.password}"}' ${base}/api/v1/auth/login
  curl -s -b jar -o /dev/null -w '%{redirect_url}\\n' '${base}/oauth2/authorize?response_type=code&client_id=${CLIENT_ID}&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Faecpilot%2Fopencde%2Foauth&scope=documents%20read&state=x&code_challenge=<S256>&code_challenge_method=S256'
Ctrl+C stops the server.`);
