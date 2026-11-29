/**
 * Bridges between projects (#207 P3): off by default; only someone who administers both projects makes one;
 * target members read the shared folder subtree / issue only; foreign ids, files outside the folder and revoked
 * bridges answer 404; the maker losing admin rights stops the sharing; everything audited.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, like } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-bridge-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = r.body;
    try {
      body = r.json();
    } catch {
      /* file */
    }
    return { status: r.statusCode, body };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, name: string, data: string) => {
      const form = new FormData();
      form.append("file", new Blob([data]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const r = await app.inject({ method: "POST", url: `/api/v1${url}`, headers: { cookie, "content-type": req.headers.get("content-type")! }, payload: Buffer.from(await req.arrayBuffer()) });
      return { status: r.statusCode, body: r.json() };
    },
  };
}
type Api = Awaited<ReturnType<typeof login>>;

describe("bridges between projects", () => {
  let admin: Api, both: Api, onlyA: Api, memberB: Api, outsider: Api;
  let A = "", B = "", C = "", shared = "", other = "", inFile = "", outFile = "", issueId = "", folderBridge = "", issueBridge = "";

  it("sets up projects A, B and C with folders, files and an issue", async () => {
    admin = await login("admin@7d.test");
    for (const k of ["both", "onlya", "memberb", "outsider"]) expect((await admin.post("/users", { email: `${k}@br.test`, name: k, password: PW })).status).toBe(200);
    const pa = (await admin.post("/projects", { code: "BRA", name: "A" })).body;
    A = pa.id;
    B = (await admin.post("/projects", { code: "BRB", name: "B" })).body.id;
    C = (await admin.post("/projects", { code: "BRC", name: "C" })).body.id;
    await admin.post(`/projects/${A}/members`, { email: "both@br.test", isProjectAdmin: true });
    await admin.post(`/projects/${B}/members`, { email: "both@br.test", isProjectAdmin: true });
    await admin.post(`/projects/${A}/members`, { email: "onlya@br.test", isProjectAdmin: true });
    await admin.post(`/projects/${B}/members`, { email: "onlya@br.test" });
    await admin.post(`/projects/${B}/members`, { email: "memberb@br.test" });
    const root = (await admin.get(`/projects/${A}/folders/${pa.rootFolderId}/contents`)).body.folders[0].id;
    shared = (await admin.post(`/projects/${A}/folders`, { parentId: root, name: "Ortak" })).body.id;
    const sub = (await admin.post(`/projects/${A}/folders`, { parentId: shared, name: "Alt" })).body.id;
    other = (await admin.post(`/projects/${A}/folders`, { parentId: root, name: "Gizli" })).body.id;
    inFile = (await admin.upload(`/projects/${A}/folders/${sub}/files`, "Paylasilan.pdf", "%PDF-1.4 ortak")).body.results[0].fileId;
    outFile = (await admin.upload(`/projects/${A}/folders/${other}/files`, "Gizli.pdf", "%PDF-1.4 gizli")).body.results[0].fileId;
    issueId = (await admin.post(`/projects/${A}/issues`, { title: "Ortak sorun", priority: "high" })).body.id;
    await admin.post(`/projects/${A}/issues/${issueId}/comments`, { body: "İlk yorum" });
    both = await login("both@br.test");
    onlyA = await login("onlya@br.test");
    memberB = await login("memberb@br.test");
    outsider = await login("outsider@br.test");
  });

  it("is off by default", async () => {
    expect((await both.get(`/projects/${A}/bridges`)).status).toBe(404);
    expect((await both.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "folder", sourceId: shared })).status).toBe(404);
    expect((await admin.put("/admin/privacy/connections/project_bridges", { enabled: true })).status).toBe(200);
  });

  it("needs administrator rights in both projects and the source's own folder or issue", async () => {
    expect((await onlyA.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "folder", sourceId: shared })).status).toBe(403);
    expect((await memberB.post(`/projects/${B}/bridges`, { targetProjectId: A, kind: "folder", sourceId: shared })).status).toBe(403);
    expect((await both.post(`/projects/${A}/bridges`, { targetProjectId: A, kind: "folder", sourceId: shared })).status).toBe(400);
    expect((await both.post(`/projects/${A}/bridges`, { targetProjectId: C, kind: "folder", sourceId: shared })).status).toBe(403);
    // A folder of another project, sent as if it were A's.
    const bRoot = (await admin.get(`/projects/${B}`)).body.rootFolderId;
    expect((await both.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "folder", sourceId: bRoot })).status).toBe(404);
    const f = await both.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "folder", sourceId: shared });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    folderBridge = f.body.id;
    expect((await both.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "folder", sourceId: shared })).status).toBe(409);
    issueBridge = (await both.post(`/projects/${A}/bridges`, { targetProjectId: B, kind: "issue", sourceId: issueId })).body.id;
    expect((await both.get(`/projects/${A}/bridges/targets`)).body.map((p: { code: string }) => p.code)).toEqual(["BRB"]);
  });

  it("lets target members read only what is shared", async () => {
    const list = await memberB.get(`/projects/${B}/bridges`);
    expect(list.status).toBe(200);
    expect(list.body.incoming.map((b: { kind: string }) => b.kind).sort()).toEqual(["folder", "issue"]);
    expect(list.body.outgoing).toEqual([]);
    const files = (await memberB.get(`/projects/${B}/bridges/${folderBridge}/files`)).body;
    expect(files).toEqual([expect.objectContaining({ fileId: inFile, name: "Paylasilan.pdf", path: "Alt", version: 1 })]);
    const dl = await memberB.get(`/projects/${B}/bridges/${folderBridge}/files/${inFile}/download`);
    expect(dl.status).toBe(200);
    expect(dl.body).toBe("%PDF-1.4 ortak");
    expect((await memberB.get(`/projects/${B}/bridges/${folderBridge}/files/${outFile}/download`)).status).toBe(404);
    const issue = (await memberB.get(`/projects/${B}/bridges/${issueBridge}/issue`)).body;
    expect(issue).toMatchObject({ title: "Ortak sorun", priority: "high", comments: [expect.objectContaining({ body: "İlk yorum" })] });
    // Direct project A ids stay closed to the B member.
    expect((await memberB.get(`/projects/${A}/issues/${issueId}`)).status).toBe(404);
    // Through another project, or not a member of B: 404.
    expect((await memberB.get(`/projects/${C}/bridges/${folderBridge}/files`)).status).toBe(404);
    expect((await outsider.get(`/projects/${B}/bridges/${folderBridge}/files`)).status).toBe(404);
    expect((await memberB.get(`/projects/${B}/bridges/${issueBridge}/files`)).status).toBe(404);
  });

  it("stops when the maker loses admin rights, when revoked, and audits", async () => {
    const members = (await admin.get(`/projects/${A}/members`)).body as { userId: string; email: string }[];
    const bothId = members.find((m) => m.email === "both@br.test")!.userId;
    const demote = await app.inject({ method: "PATCH", url: `/api/v1/projects/${A}/members/${bothId}`, headers: { cookie: (await loginCookie()) }, payload: { isProjectAdmin: false } });
    expect(demote.statusCode, demote.body).toBe(200);
    expect((await memberB.get(`/projects/${B}/bridges/${folderBridge}/files`)).status).toBe(404);
    const again = await app.inject({ method: "PATCH", url: `/api/v1/projects/${A}/members/${bothId}`, headers: { cookie: (await loginCookie()) }, payload: { isProjectAdmin: true } });
    expect(again.statusCode).toBe(200);
    expect((await memberB.get(`/projects/${B}/bridges/${folderBridge}/files`)).status).toBe(200);
    expect((await memberB.del(`/projects/${B}/bridges/${folderBridge}`)).status).toBe(403);
    expect((await both.del(`/projects/${B}/bridges/${folderBridge}`)).status).toBe(200);
    expect((await memberB.get(`/projects/${B}/bridges/${folderBridge}/files`)).status).toBe(404);
    const actions = (await handle.db.select({ action: auditLog.action, projectId: auditLog.projectId }).from(auditLog).where(and(like(auditLog.action, "bridge.%")))).map((r) => `${r.action}:${r.projectId === A ? "A" : r.projectId === B ? "B" : "?"}`);
    expect(actions).toEqual(expect.arrayContaining(["bridge.created:A", "bridge.created:B", "bridge.revoked:A", "bridge.revoked:B"]));
    const downloads = await handle.db.select().from(auditLog).where(eq(auditLog.action, "file.downloaded"));
    expect(downloads.filter((d) => (d.details as { via?: string }).via === "bridge").length).toBe(2);
  });
});

async function loginCookie(): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@7d.test", password: PW } });
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
