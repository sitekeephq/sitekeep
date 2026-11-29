// Review page (issue #207): markups and stamps scoped to the review (released to the file explicitly),
// back to the previous step, files added / removed while the review runs.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, notifications, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-review-page-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@rp.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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

function client(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, raw: res };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    put: (u: string, p: unknown) => call("PUT", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, list: { name: string; data: string }[]) => {
      const form = new FormData();
      for (const f of list) form.append("file", new Blob([f.data]), f.name);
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
type Client = ReturnType<typeof client>;

const stamp = { type: "stamp", color: "#dc6803", width: 2, at: [100, 700], stamp: "revise", note: "", size: 18 };
const rect = { type: "rect", color: "#1f4e79", width: 2, from: [10, 10], to: [80, 60] };

describe("review page", () => {
  let admin: Client, murat: Client, semih: Client, aytug: Client, other: Client;
  const ids: Record<string, string> = {};
  let pid: string, folderId: string, templateId: string, rid: string;
  let vA: string, vB: string, vC: string, vD: string;
  const P = () => `/projects/${pid}`;
  const R = () => `${P()}/reviews/${rid}`;

  it("starts a two-step review", async () => {
    admin = client(await login("admin@rp.test"));
    const project = (await admin.post("/projects", { code: "RP", name: "Review page" })).body;
    pid = project.id;
    for (const key of ["murat", "semih", "aytug", "other"]) {
      ids[key] = (await admin.post("/users", { email: `${key}@rp.test`, name: key, password: PW })).body.id;
      expect((await admin.post(`${P()}/members`, { email: `${key}@rp.test` })).status).toBe(200);
    }
    [murat, semih, aytug, other] = await Promise.all(["murat", "semih", "aytug", "other"].map(async (k) => client(await login(`${k}@rp.test`))));
    const wip = (await admin.get(`${P()}/folders/${project.rootFolderId}/contents`)).body.folders[0].id;
    folderId = (await admin.post(`${P()}/folders`, { parentId: wip, name: "Tasarım" })).body.id;
    const perm = await admin.put(`${P()}/folders/${folderId}/permissions`, { entries: [{ subjectType: "user", subjectId: ids.murat, level: "edit" }] });
    expect(perm.status, JSON.stringify(perm.body)).toBe(200);
    expect((await murat.upload(`${P()}/folders/${folderId}/files`, ["A", "B", "C", "D"].map((n) => ({ name: `${n}.pdf`, data: `${n} içerik` })))).status).toBe(200);
    const contents = (await murat.get(`${P()}/folders/${folderId}/contents`)).body.files as { name: string; latest: { id: string } }[];
    [vA, vB, vC, vD] = ["A.pdf", "B.pdf", "C.pdf", "D.pdf"].map((n) => contents.find((f) => f.name === n)!.latest.id);
    const steps = [
      { name: "Kontrol", assignees: [{ type: "user", id: ids.semih }], rule: "any", days: 3, outcomes: ["approved", "rejected"] },
      { name: "Onay", assignees: [{ type: "user", id: ids.aytug }], rule: "any", days: 2, outcomes: ["approved", "rejected"] },
    ];
    templateId = (await admin.post(`${P()}/workflow-templates`, { kind: "review", name: "İki adım", steps })).body.id;
    const r = await murat.post(`${P()}/reviews`, { name: "Set", templateId, versionIds: [vA, vB] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    rid = r.body.id;
    expect(r.body).toMatchObject({ canReturn: false, canEditFiles: true, canMarkup: true });
    const files = r.body.files as { id: string }[];
    const submit = await semih.post(`${R()}/submit`, { files: files.map((f) => ({ reviewFileId: f.id, outcome: "approved", comment: "tamam" })) });
    expect(submit.status, JSON.stringify(submit.body)).toBe(200);
    expect(submit.body.stepIndex).toBe(1);
  });

  it("keeps review markups and stamps inside the review until released", async () => {
    const created = await aytug.post(`${R()}/markups`, { versionId: vA, page: 1, shapes: [stamp, rect] });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body).toMatchObject({ reviewId: rid, releasedAt: null, published: false });
    const mid = created.body.id;
    // One stamp model with the PDF viewer (#241): a kind from MARKUP_STAMPS, not free text.
    const freeText = { type: "stamp", color: "#d92d20", width: 2, at: [10, 10], text: "REVİZE", size: 18 };
    expect((await aytug.post(`${R()}/markups`, { versionId: vA, page: 1, shapes: [freeText] })).status).toBe(400);
    // A version not pinned in the review, and a member who cannot see the review.
    expect((await aytug.post(`${R()}/markups`, { versionId: vC, page: 1, shapes: [rect] })).status).toBe(404);
    expect((await other.post(`${R()}/markups`, { versionId: vA, page: 1, shapes: [rect] })).status).toBe(404);
    expect((await other.get(`${R()}/markups`)).status).toBe(404);

    // Everyone on the review sees it there; the file's general markups do not show it.
    const inReview = await semih.get(`${R()}/markups?versionId=${vA}`);
    expect(inReview.body.map((m: { id: string }) => m.id)).toEqual([mid]);
    expect((await murat.get(`${P()}/versions/${vA}/markups`)).body).toEqual([]);
    expect((await admin.get(`${P()}/versions/${vA}/markups`)).body).toEqual([]);
    // The file's markup routes do not change it.
    expect((await aytug.patch(`${P()}/markups/${mid}`, { shapes: [rect] })).status).toBe(409);
    expect((await murat.post(`${P()}/markups/${mid}/publish`)).status).toBe(404);

    // Only its author changes it on the review.
    expect((await semih.patch(`${R()}/markups/${mid}`, { shapes: [rect] })).status).toBe(403);
    expect((await aytug.patch(`${R()}/markups/${mid}`, { shapes: [stamp] })).status).toBe(200);

    // Release: author, starter or admin, with markup rights on the file (aytug has no folder rights).
    expect((await semih.post(`${R()}/markups/${mid}/release`)).status).toBe(403);
    expect((await aytug.post(`${R()}/markups/${mid}/release`)).status).toBe(404);
    const released = await murat.post(`${R()}/markups/${mid}/release`);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body.releasedAt).toBeTruthy();
    expect((await admin.get(`${P()}/versions/${vA}/markups`)).body.map((m: { id: string }) => m.id)).toEqual([mid]);
    const [log] = await handle.db.select().from(auditLog).where(eq(auditLog.action, "markup.released"));
    expect(log).toMatchObject({ userId: ids.murat, targetType: "file" });
    // Released: no more changes from the review page.
    expect((await aytug.del(`${R()}/markups/${mid}`)).status).toBe(409);
  });

  it("serves the pinned PDF to the review's people", async () => {
    const detail = (await aytug.get(R())).body;
    const a = detail.files.find((f: { fileName: string }) => f.fileName === "A.pdf");
    const res = await app.inject({ method: "GET", url: `/api/v1${R()}/files/${a.id}/content`, headers: { cookie: await login("aytug@rp.test") } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.body).toBe("A içerik");
    const denied = await app.inject({ method: "GET", url: `/api/v1${R()}/files/${a.id}/content`, headers: { cookie: await login("other@rp.test") } });
    expect(denied.statusCode).toBe(404);
  });

  it("sends the review back to the previous step", async () => {
    expect((await other.post(`${R()}/return`, {})).status).toBe(404);
    expect((await semih.post(`${R()}/return`, {})).status).toBe(403);
    expect((await aytug.get(R())).body.canReturn).toBe(true);
    expect((await aytug.post(`${R()}/return`, { stepIndex: 0 })).status).toBe(409);
    const back = await aytug.post(`${R()}/return`, { comment: "Eksik pafta", stepIndex: 1 });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ stepIndex: 0, status: "running", canReturn: false });
    // Step 0's answers are withdrawn (kept in the action), the files lose its result.
    expect(back.body.marks).toEqual([]);
    expect(back.body.files.every((f: { stepResults: Record<string, string> }) => !f.stepResults["0"])).toBe(true);
    const action = back.body.actions.find((x: { kind: string }) => x.kind === "return_step");
    expect(action).toMatchObject({ userId: ids.aytug, comment: "Eksik pafta", details: { from: 1, to: 0 } });
    expect(action.details.withdrawn).toHaveLength(2);
    const sent = await handle.db.select().from(notifications).where(and(eq(notifications.userId, ids.semih), eq(notifications.kind, "review.assigned")));
    expect(sent).toHaveLength(2);
    expect(await handle.db.select().from(notifications).where(eq(notifications.kind, "review.returned_step"))).toHaveLength(1);
    expect(await handle.db.select().from(auditLog).where(eq(auditLog.action, "review.returned_step"))).toHaveLength(1);
    // The previous step's people can answer again.
    const again = await semih.post(`${R()}/submit`, {
      stepIndex: 0,
      files: back.body.files.map((f: { id: string }) => ({ reviewFileId: f.id, outcome: "approved" })),
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.stepIndex).toBe(1);
  });

  it("adds and removes files while the review runs", async () => {
    expect((await semih.post(`${R()}/files`, { versionIds: [vC] })).status).toBe(403);
    const added = await murat.post(`${R()}/files`, { versionIds: [vC, vD] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.files.map((f: { fileName: string }) => f.fileName)).toEqual(["A.pdf", "B.pdf", "C.pdf", "D.pdf"]);
    expect((await murat.post(`${R()}/files`, { versionIds: [vC] })).status).toBe(409);
    expect(added.body.actions.at(-1)).toMatchObject({ kind: "files_added", userId: ids.murat });
    expect(await handle.db.select().from(notifications).where(and(eq(notifications.userId, ids.aytug), eq(notifications.kind, "review.files_changed")))).toHaveLength(1);

    const byName = (n: string) => added.body.files.find((f: { fileName: string }) => f.fileName === n).id as string;
    expect((await aytug.del(`${R()}/files/${byName("B.pdf")}`)).status).toBe(403);
    const removed = await murat.del(`${R()}/files/${byName("B.pdf")}?comment=yanl%C4%B1%C5%9F`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.files.map((f: { fileName: string }) => f.fileName)).toEqual(["A.pdf", "C.pdf", "D.pdf"]);
    expect(removed.body.actions.at(-1)).toMatchObject({ kind: "files_removed", comment: "yanlış", details: { files: [{ name: "B.pdf", version: 1 }] } });
    expect(await handle.db.select().from(auditLog).where(eq(auditLog.action, "review.files_removed"))).toHaveLength(1);
    for (const n of ["C.pdf", "D.pdf"]) expect((await murat.del(`${R()}/files/${byName(n)}`)).status).toBe(200);
    expect((await murat.del(`${R()}/files/${byName("A.pdf")}`)).status).toBe(409);
  });

  it("closes markups and file changes once the review ends", async () => {
    const d = (await aytug.get(R())).body;
    const done = await aytug.post(`${R()}/submit`, { stepIndex: 1, files: d.files.map((f: { id: string }) => ({ reviewFileId: f.id, outcome: "approved" })) });
    expect(done.body).toMatchObject({ status: "completed", canMarkup: false, canEditFiles: false, canReturn: false });
    expect((await aytug.post(`${R()}/markups`, { versionId: vA, page: 1, shapes: [rect] })).status).toBe(409);
    expect((await murat.post(`${R()}/files`, { versionIds: [vB] })).status).toBe(409);
    expect((await admin.post(`${R()}/return`, {})).status).toBe(409);
  });
});
