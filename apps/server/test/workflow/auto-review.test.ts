/**
 * #213: automatic review start rules (Forma "Review auto-triggers"): upload / new version / copy /
 * move triggers, subfolders, batching, initiator modes, permission refusal, idempotency, no loop,
 * disabled rules, the rule test and the folder path helper.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import { folderPathMatcher, renderAutoReviewTitle } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, autoReviewItems, jobs as jobsTable, notifications, reviewFiles, reviews, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { AUTO_REVIEW_JOB, queueAutoReviews, runAutoReviewJob } from "../../src/workflow/auto-review.js";

let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-ar-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values({ email: "admin@ar.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, items: { name: string; data?: string }[]) => {
      const form = new FormData();
      for (const f of items) form.append("file", new Blob([f.data ?? `içerik ${f.name} ${Math.random()}`]), f.name);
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
type Client = ReturnType<typeof api>;

/** The batch window has passed: the rule jobs run (through the queue, interactive lane first). */
async function flush() {
  await handle.db
    .update(jobsTable)
    .set({ runAfter: null })
    .where(and(eq(jobsTable.kind, AUTO_REVIEW_JOB), eq(jobsTable.status, "queued")));
  await jobs.drain();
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

describe("auto review helpers", () => {
  it("renders titles with placeholders and drops empty ones", () => {
    const base = { files: ["NTY-ARC-0001.pdf"], folder: "ARC", date: new Date(2026, 10, 29), rule: "GLM-ARC" };
    expect(renderAutoReviewTitle("{discipline} Onay - Otomatik", { ...base, fields: { Disiplin: "ARC" } })).toBe("ARC Onay - Otomatik");
    expect(renderAutoReviewTitle("{discipline} Onay - Otomatik", base)).toBe("Onay - Otomatik");
    expect(renderAutoReviewTitle("{file} · {folder} · {date}", { ...base, files: ["a.pdf", "b.pdf", "c.pdf"] })).toBe("a.pdf +2 · ARC · 29.11.2026");
    expect(renderAutoReviewTitle("{rule} {count} {Disiplin}", { ...base, fields: { Disiplin: "STR" } })).toBe("GLM-ARC 1 STR");
  });

  it("matches folder paths with * and **", () => {
    const m = folderPathMatcher("**/01-Paylaşılan (Shared for Review)/**/ARC");
    expect(m("01-TASARIM/01-Paylaşılan (Shared for Review)/02_HAT/ARC")).toBe(true);
    expect(m("01-TASARIM/01-PAYLAŞILAN (SHARED FOR REVIEW)/ARC")).toBe(true);
    expect(m("01-TASARIM/01-Paylaşılan (Shared for Review)/02_HAT/STR")).toBe(false);
    expect(folderPathMatcher("*/0?_HAT")("A/0?_HAT")).toBe(true);
    expect(folderPathMatcher("01-*")("01-TASARIM")).toBe(true);
    expect(folderPathMatcher("01-*")("01-TASARIM/X")).toBe(false);
  });

  it("runs in the interactive lane", () => {
    expect(jobs.laneOf(AUTO_REVIEW_JOB)).toBe("interactive");
  });
});

describe("automatic review rules (#213)", () => {
  let admin: Client, murat: Client, ufuk: Client;
  const ids: Record<string, string> = {};
  let pid: string, root: string, shared: string, sub: string, other: string, templateId: string, ruleId: string;
  const P = () => `/projects/${pid}`;
  const reviewsOf = async () => handle.db.select().from(reviews).where(eq(reviews.projectId, pid));
  const filesIn = async (reviewId: string) => handle.db.select().from(reviewFiles).where(eq(reviewFiles.reviewId, reviewId));
  const contents = async (folder: string) => (await admin.get(`${P()}/folders/${folder}/contents`)).body.files as { id: string; name: string; latest: { id: string } }[];

  it("sets up a project, a review template and a rule (project admins only)", async () => {
    admin = api(await login("admin@ar.test"));
    ids.admin = (await handle.db.select().from(users).where(eq(users.email, "admin@ar.test")))[0]!.id;
    const p = await admin.post("/projects", { code: "NTY", name: "Natoyolu" });
    pid = p.body.id;
    root = p.body.rootFolderId;
    for (const [key, name] of [["murat", "Murat"], ["ufuk", "Ufuk"]] as const) {
      ids[key] = (await admin.post("/users", { email: `${key}@ar.test`, name, password: PW })).body.id;
      expect((await admin.post(`${P()}/members`, { email: `${key}@ar.test` })).status).toBe(200);
    }
    murat = api(await login("murat@ar.test"));
    ufuk = api(await login("ufuk@ar.test"));
    shared = (await admin.post(`${P()}/folders`, { parentId: root, name: "01-Paylaşılan (Shared for Review)" })).body.id;
    sub = (await admin.post(`${P()}/folders`, { parentId: shared, name: "ARC" })).body.id;
    other = (await admin.post(`${P()}/folders`, { parentId: root, name: "Diğer" })).body.id;
    const std = await admin.post(`${P()}/naming-standards`, STANDARD);
    await admin.patch(`${P()}/folders/${shared}`, { namingStandardId: std.body.id });
    for (const f of [shared, other])
      await admin.put(`${P()}/folders/${f}/permissions`, {
        entries: [
          { subjectType: "user", subjectId: ids.murat, level: "edit" },
          { subjectType: "user", subjectId: ids.ufuk, level: "upload_only" },
        ],
      });
    const steps = [{ name: "Onay", assignees: [{ type: "role", id: "project_admin" }], rule: "any", days: 3, outcomes: ["approved", "rejected"] }];
    templateId = (await admin.post(`${P()}/workflow-templates`, { kind: "review", name: "GLM-ARC", steps })).body.id;

    const body = {
      name: "GLM-ARC Onay Tetikleyici",
      folderIds: [shared],
      events: ["upload", "copy"],
      templateId,
      titlePattern: "{discipline} Onay - Otomatik",
    };
    expect((await murat.post(`${P()}/auto-review-rules`, body)).status).toBe(403);
    const r = await admin.post(`${P()}/auto-review-rules`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, initiator: "uploader", includeSubfolders: false, templateName: "GLM-ARC", ownerId: ids.admin });
    ruleId = r.body.id;
    const [created] = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "auto_review_rule.created"), eq(auditLog.targetId, ruleId)));
    expect(created).toBeTruthy();
  });

  it("batches the files of one upload window into one review started by the uploader", async () => {
    const up = await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0001.txt" }, { name: "NTY-ARC-0002.txt" }]);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect((await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0003.txt" }])).status).toBe(200);
    const queued = await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, AUTO_REVIEW_JOB), eq(jobsTable.status, "queued")));
    expect(queued).toHaveLength(1);
    expect(queued[0]!.runAfter!.getTime()).toBeGreaterThan(Date.now() + 30_000);
    // Not before the window ends.
    await jobs.drain();
    expect(await reviewsOf()).toHaveLength(0);
    await flush();
    const list = await reviewsOf();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "ARC Onay - Otomatik", createdBy: ids.murat });
    expect(await filesIn(list[0]!.id)).toHaveLength(3);
    const [audited] = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "review.started"), eq(auditLog.targetId, list[0]!.id)));
    expect(audited!.details).toMatchObject({ autoReviewRuleId: ruleId });
    const [auto] = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "auto_review.started"), eq(auditLog.targetId, list[0]!.id)));
    expect(auto!.details).toMatchObject({ files: 3, events: ["upload"] });
    // The rule lists its last run.
    const rules = (await admin.get(`${P()}/auto-review-rules`)).body;
    expect(rules[0].lastRun).toMatchObject({ status: "started", files: 3, reviewId: list[0]!.id });
  });

  it("is idempotent: a retried job or a repeated event starts nothing new", async () => {
    const [item] = await handle.db.select().from(autoReviewItems).where(eq(autoReviewItems.ruleId, ruleId));
    await runAutoReviewJob({ db: handle.db, jobs }, { id: item!.jobId!, payload: { ruleId } });
    const again = await queueAutoReviews(handle.db, jobs, {
      projectId: pid,
      folderId: shared,
      fileId: item!.fileId,
      versionId: item!.fileVersionId,
      event: "upload",
      actorId: ids.murat,
    });
    expect(again).toBe(0);
    await flush();
    expect(await reviewsOf()).toHaveLength(1);
  });

  it("listens only to its events: a new version needs 'version', a copy into the folder triggers", async () => {
    expect((await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0001.txt" }])).status).toBe(200);
    await flush();
    expect(await reviewsOf()).toHaveLength(1);
    const src = await murat.upload(`${P()}/folders/${other}/files`, [{ name: "NTY-STR-0009.txt" }]);
    expect(src.status).toBe(200);
    const copied = await murat.post(`${P()}/files/${src.body.results[0].fileId}/copy`, { folderId: shared });
    expect(copied.status, JSON.stringify(copied.body)).toBe(200);
    await flush();
    const list = await reviewsOf();
    expect(list).toHaveLength(2);
    expect(list.find((r) => r.name === "STR Onay - Otomatik")).toBeTruthy();
  });

  it("subfolders trigger only with 'include subfolders'; a move needs the 'move' event", async () => {
    expect((await murat.upload(`${P()}/folders/${sub}/files`, [{ name: "NTY-ARC-0100.txt" }])).status).toBe(200);
    await flush();
    expect(await reviewsOf()).toHaveLength(2);
    expect((await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { includeSubfolders: true, events: ["upload", "copy", "move"] })).status).toBe(200);
    expect((await murat.upload(`${P()}/folders/${sub}/files`, [{ name: "NTY-ARC-0101.txt" }])).status).toBe(200);
    const src = await murat.upload(`${P()}/folders/${other}/files`, [{ name: "NTY-ARC-0102.txt" }]);
    expect((await murat.patch(`${P()}/files/${src.body.results[0].fileId}`, { folderId: sub })).status).toBe(200);
    await flush();
    const list = await reviewsOf();
    expect(list).toHaveLength(3);
    const latest = list.sort((a, b) => b.number - a.number)[0]!;
    const rf = await filesIn(latest.id);
    expect(rf).toHaveLength(2);
    const items = await handle.db.select().from(autoReviewItems).where(eq(autoReviewItems.reviewId, latest.id));
    expect(items.map((i) => i.event).sort()).toEqual(["move", "upload"]);
  });

  it("initiator 'owner': the rule owner starts the review", async () => {
    expect((await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { initiator: "owner" })).status).toBe(200);
    expect((await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0200.txt" }])).status).toBe(200);
    await flush();
    const latest = (await reviewsOf()).sort((a, b) => b.number - a.number)[0]!;
    expect(latest.createdBy).toBe(ids.admin);
    expect((await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { initiator: "uploader" })).status).toBe(200);
  });

  it("refuses an initiator who may not start a review there: logged, the owner notified, nothing started", async () => {
    const before = (await reviewsOf()).length;
    const up = await ufuk.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0300.txt" }]);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    await flush();
    expect(await reviewsOf()).toHaveLength(before);
    const [item] = await handle.db
      .select()
      .from(autoReviewItems)
      .where(and(eq(autoReviewItems.ruleId, ruleId), eq(autoReviewItems.actorId, ids.ufuk)));
    expect(item).toMatchObject({ status: "denied", reviewId: null });
    expect(item!.error).toContain("NTY-ARC-0300.txt");
    const [denied] = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "auto_review.denied"), eq(auditLog.targetId, ruleId)));
    expect(denied).toBeTruthy();
    const notes = await handle.db.select().from(notifications).where(and(eq(notifications.userId, ids.admin), eq(notifications.kind, "auto_review.denied")));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.link).toContain("sekme=otomatik-inceleme");
  });

  it("does not loop: approved copies a review puts into the rule's folder do not start another review", async () => {
    const src = await murat.upload(`${P()}/folders/${other}/files`, [{ name: "NTY-ARC-0400.txt" }]);
    await flush();
    const versionId = (await contents(other)).find((f) => f.name === "NTY-ARC-0400.txt")!.latest.id;
    expect(src.status).toBe(200);
    const started = await admin.post(`${P()}/reviews`, { name: "Elle", templateId, versionIds: [versionId], targetFolderId: shared });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const detail = (await admin.get(`${P()}/reviews/${started.body.id}`)).body;
    const done = await admin.post(`${P()}/reviews/${started.body.id}/submit`, {
      files: detail.files.map((f: { id: string }) => ({ reviewFileId: f.id, outcome: "approved" })),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await jobs.drain();
    const copy = (await contents(shared)).find((f) => f.name === "NTY-ARC-0400.txt");
    expect(copy, "the approved file was copied into the rule's folder").toBeTruthy();
    const items = await handle.db.select().from(autoReviewItems).where(eq(autoReviewItems.fileId, copy!.id));
    expect(items).toHaveLength(0);
    const count = (await reviewsOf()).length;
    await flush();
    expect(await reviewsOf()).toHaveLength(count);
  });

  it("a disabled rule starts nothing, also for files it picked up before it was switched off", async () => {
    const before = (await reviewsOf()).length;
    expect((await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0500.txt" }])).status).toBe(200);
    expect((await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { enabled: false })).status).toBe(200);
    expect((await murat.upload(`${P()}/folders/${shared}/files`, [{ name: "NTY-ARC-0501.txt" }])).status).toBe(200);
    await flush();
    expect(await reviewsOf()).toHaveLength(before);
    const rows = await handle.db.select().from(autoReviewItems).where(eq(autoReviewItems.ruleId, ruleId));
    expect(rows.find((r) => r.status === "skipped" && r.error === "disabled")).toBeTruthy();
    expect(rows.length).toBeGreaterThan(0);
    const names = (await contents(shared)).filter((f) => f.name === "NTY-ARC-0501.txt").map((f) => f.id);
    expect(await handle.db.select().from(autoReviewItems).where(inArray(autoReviewItems.fileId, names))).toHaveLength(0);
  });

  it("ignores Forma Sync imports", async () => {
    expect((await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { enabled: true })).status).toBe(200);
    const f = (await contents(shared))[0]!;
    expect(
      await queueAutoReviews(handle.db, jobs, { projectId: pid, folderId: shared, fileId: f.id, versionId: f.latest.id, event: "version", actorId: ids.murat, via: "autodesk" }),
    ).toBe(0);
  });

  it("tests a rule and finds folders by path for the bulk helper", async () => {
    const t = await admin.post(`${P()}/auto-review-rules/test`, { folderIds: [shared], includeSubfolders: true, templateId, titlePattern: "{discipline} Onay - Otomatik", name: "X" });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.folders.map((f: { direct: boolean }) => f.direct).sort()).toEqual([false, true]);
    expect(t.body.filesTotal).toBeGreaterThan(3);
    expect(t.body.sampleTitle).toMatch(/Onay - Otomatik$/);
    const found = await admin.post(`${P()}/auto-review-rules/folders-by-path`, { pattern: "**/ARC" });
    expect(found.body.folders.map((f: { id: string }) => f.id)).toEqual([sub]);
    const added = await admin.patch(`${P()}/auto-review-rules/${ruleId}`, { addFolderIds: [sub, other] });
    expect(added.body.folderIds.sort()).toEqual([shared, sub, other].sort());
    expect((await murat.post(`${P()}/auto-review-rules/test`, { folderIds: [shared] })).status).toBe(403);
  });

  it("deletes a rule; its reviews stay", async () => {
    const before = (await reviewsOf()).length;
    expect((await admin.del(`${P()}/auto-review-rules/${ruleId}`)).status).toBe(200);
    expect((await admin.get(`${P()}/auto-review-rules`)).body).toEqual([]);
    expect(await reviewsOf()).toHaveLength(before);
  });
});
