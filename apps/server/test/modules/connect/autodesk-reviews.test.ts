/**
 * Forma Sync: ACC reviews with their content (Connect 0.7.0, issue #208), Autodesk faked behind fetch with
 * payloads shaped like the DIKIMEVI-NATOYOLU ones: 3 reviews (sequenceId 1 VOID, 2 CLOSED, 3 OPEN), a 4-step
 * GLM workflow, 14 file versions. Reviews imported by 0.6.0 (title only, numbers reversed) are upgraded in
 * place on the next incremental sync; steps, people (by e-mail, else by name), approval, files (linked or
 * awaited, linked late when the file arrives), ACC numbers; no duplicates, no notifications or reminders.
 * Connect 0.9.0: SiteKeep number = ACC sequenceId when free, key ACC-REV-<full id>, steps once each from ACC's
 * workflow (history keeps a step sent back), people from ACC's project users when the sync did not read them,
 * files linked by the approval copy or by the same ACC file in another version.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { encryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { fileVersions, files, notifications, projectMembers, reviewFiles, reviews, users, workflowInstances, workflowTemplates } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { runDueReminders } from "../../../src/workflow/reminders.js";
import { autodeskConnections, autodeskFileImports, externalEntities, externalEntityLinks, integrationSyncRuns } from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { enqueueAutodeskSync } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/sync.js";
import { bindWaitingReviews } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/reviews.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const STEPS = ["Başlatan", "İnceleme", "Onay", "Son Onay"];
const WF = "194878e4-f4ab-43b2-8a2b-024c5c8e61a3";
const person = (autodeskId: string, name: string) => ({ autodeskId, name });

const accReviews = [
  { id: "rev-1", sequenceId: 1, name: "Eski sunum", status: "VOID", workflowId: WF, createdBy: person("ORHAN", "Orhan DEMİR"), approvedBy: {}, createdAt: "2026-11-20T08:00:00Z", updatedAt: "2026-11-21T08:00:00Z" },
  {
    id: "17e862dd",
    sequenceId: 2,
    name: "GEO-FAHRİ KORUTÜRK İSTASYONU P2 TÜNELİ KAZI DESTEK SUNUMU REV-A",
    status: "CLOSED",
    workflowId: WF,
    createdBy: person("ORHAN", "Orhan DEMİR"),
    approvedBy: person("MERTCAN", "Mertcan Sarı"),
    approvedAt: "2026-11-28T18:30:39Z",
    finishedAt: "2026-11-28T18:30:40Z",
    createdAt: "2026-11-25T08:00:00Z",
    updatedAt: "2026-11-28T18:30:40Z",
  },
  {
    id: "rev-3",
    sequenceId: 3,
    name: "Açık inceleme",
    status: "OPEN",
    workflowId: WF,
    currentStepId: "s2",
    currentStepDueDate: "2026-11-27T14:33:00Z",
    createdBy: person("ORHAN", "Orhan DEMİR"),
    nextActionBy: { claimedBy: [], candidates: { users: [person("OZGUR", "Özgür Camoğlu")], roles: [], companies: [] } },
    createdAt: "2026-11-26T08:00:00Z",
    updatedAt: "2026-11-26T09:00:00Z",
  },
];
const REV4 = "5c1b2a90-1111-4222-8333-944455556666";
const progress = (id: string) =>
  id === REV4
    ? [
        { stepId: "s0", stepName: "Başlatan", status: "COMPLETED", actionBy: person("AYSE", "Ayşe Yılmaz"), endTime: "2026-11-27T08:00:00Z" },
        { stepId: "s1", stepName: "İnceleme", status: "COMPLETED", actionBy: person("OZGUR", "Özgür Camoğlu"), endTime: "2026-11-27T09:00:00Z" },
        { stepId: "s2", stepName: "Onay", status: "REJECTED", actionBy: person("MERTCAN", "Mertcan Sarı"), endTime: "2026-11-27T10:00:00Z", notes: "Geri gönderildi" },
        { stepId: "s1", stepName: "İnceleme", status: "CLAIMED", claimedBy: [person("OZGUR", "Özgür Camoğlu")], dueDate: "2026-11-30T10:00:00Z" },
      ]
    : STEPS.map((name, i) => ({
    stepId: `s${i}`,
    stepName: name,
    status: id === "rev-3" ? (i < 2 ? "COMPLETED" : i === 2 ? "IN_PROGRESS" : "NOT_STARTED") : "COMPLETED",
    actionBy: i === 0 ? person("ORHAN", "Orhan DEMİR") : i === 3 ? person("MERTCAN", "Mertcan Sarı") : person("OZGUR", "Özgür Camoğlu"),
    claimedBy: [],
    endTime: id === "rev-3" && i >= 2 ? null : `2026-11-2${5 + Math.min(i, 3)}T10:00:00Z`,
    notes: i === 1 ? "Kesitler uygun" : null,
  }));
const versions = Array.from({ length: 14 }, (_, i) => ({
  urn: `urn:adsk.wipprod:fs.file:vf.f${i}?version=1`,
  itemUrn: `urn:adsk.wipprod:dm.lineage:f${i}`,
  name: `P2-${String(i + 1).padStart(2, "0")}.${["dwg", "pdf", "xlsx"][i % 3]}`,
  approveStatus: { label: "Approved", value: "APPROVED" },
  copiedFileVersionUrn: null,
}));
// rev-4: one file approved and copied by ACC (the copy is in SiteKeep), one whose ACC file is in SiteKeep in
// another version, one not in SiteKeep.
const versions4 = [
  { urn: "urn:adsk.wipprod:fs.file:vf.g0?version=1", itemUrn: "urn:adsk.wipprod:dm.lineage:g0", name: "K-01.pdf", approveStatus: { label: "Approved" }, copiedFileVersionUrn: "urn:adsk.wipprod:fs.file:vf.c0?version=1" },
  { urn: "urn:adsk.wipprod:fs.file:vf.g1?version=2", itemUrn: "urn:adsk.wipprod:dm.lineage:g1", name: "K-02.dwg", approveStatus: { label: "Approved" }, copiedFileVersionUrn: null },
  { urn: "urn:adsk.wipprod:fs.file:vf.g2?version=1", itemUrn: "urn:adsk.wipprod:dm.lineage:g2", name: "K-03.xlsx", approveStatus: null, copiedFileVersionUrn: null },
];
const calls: URL[] = [];

function fakeAcc(input: unknown): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  calls.push(url);
  const p = url.pathname;
  const m = /\/reviews\/([^/]+)\/(progress|versions)$/.exec(p);
  if (m) return m[2] === "progress" ? json({ results: progress(m[1]!) }) : json({ results: m[1] === "17e862dd" ? versions : m[1] === REV4 ? versions4 : [], pagination: { hasMore: false } });
  if (p.endsWith(`/workflows/${WF}`)) return json({ id: WF, name: "GLM-Onay", steps: STEPS.map((name, i) => ({ id: `s${i}`, name })) });
  // ACC's project users (users are not among the connection's kinds): Ayşe only here.
  if (p.endsWith("/construction/admin/v1/projects/acc-1/users")) return json({ results: [{ id: "u-AYSE", autodeskId: "AYSE", name: "Ayşe Yılmaz", email: "Ayse@GLM.test" }], pagination: { hasMore: false } });
  if (p.endsWith("/reviews")) return json({ results: accReviews, pagination: { hasMore: false } });
  return json({ message: `unexpected ${p}` }, 500);
}

describe("Forma Sync: ACC reviews with steps, people, files and numbers (#208)", () => {
  const key = Buffer.alloc(32, 31);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let storage: LocalStorage;
  let dataDir: string;
  let cookie: string;
  let pid: string;
  let cid: string;
  let adminId: string;
  let mertcanId: string;
  let folderId: string;

  const reviewOf = async (externalId: string) => {
    const [l] = await handle.db.select().from(externalEntityLinks).where(and(eq(externalEntityLinks.kind, "review"), eq(externalEntityLinks.externalId, externalId)));
    return (await handle.db.select().from(reviews).where(eq(reviews.id, l!.nativeId)))[0]!;
  };
  const sync = async () => {
    await enqueueAutodeskSync(handle.db, jobs, cid, "manual");
    await jobs.drain();
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-reviews-"));
    handle = await openDb("memory://");
    storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({ db: handle.db, storage, jobs, secretKey: key });
    const hash = await hashPassword("Sifre-1234567");
    const rows = await handle.db
      .insert(users)
      .values([
        { email: "admin@rev.test", name: "Yönetici", passwordHash: hash, isAdmin: true },
        { email: "mertcan.sari@glm.test", name: "Mertcan Sarı", passwordHash: hash },
      ])
      .returning();
    adminId = rows[0]!.id;
    mertcanId = rows[1]!.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@rev.test", password: "Sifre-1234567" } });
    cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
    const call = (method: "POST", url: string, payload: unknown) => app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    const project = (await call("POST", "/projects", { code: "NAT", name: "Natoyolu", template: "empty" })).json();
    pid = project.id;
    await call("POST", `/projects/${pid}/members`, { email: "mertcan.sari@glm.test", isProjectAdmin: false });
    folderId = (await call("POST", `/projects/${pid}/folders`, { parentId: project.rootFolderId, name: "01-WIP" })).json().id;
    // The project's GLM workflow template, made with ACC's step names (natoyolu_workflows.py).
    await handle.db.insert(workflowTemplates).values({
      projectId: pid,
      kind: "review",
      name: "GLM-Onay",
      steps: STEPS.map((name) => ({ name, assignees: [{ type: "user", id: mertcanId }], rule: "any", days: 2 })),
      createdBy: adminId,
    });
    const [c] = await handle.db
      .insert(autodeskConnections)
      .values({
        projectId: pid,
        clientId: "client",
        externalProjectId: "b.acc-1",
        externalHubId: "b.hub",
        region: "EMEA",
        regionSource: "detected",
        accessTokenEnc: encryptSecret(key, "access"),
        refreshTokenEnc: encryptSecret(key, "refresh"),
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        status: "ready",
        enabled: true,
        syncKinds: ["review"],
        createdBy: adminId,
      })
      .returning();
    cid = c!.id;
    // ACC project users the sync read earlier (e-mail per autodeskId).
    for (const [id, name, email] of [["ORHAN", "Orhan DEMİR", "orhan@other.test"], ["MERTCAN", "Mertcan Sarı", "mertcan.sari@glm.test"], ["OZGUR", "Özgür Camoğlu", "ozgur@other.test"]]) {
      await handle.db.insert(externalEntities).values({ connectionId: cid, kind: "user", externalId: `u-${id}`, payload: { id: `u-${id}`, autodeskId: id, name, email }, contentHash: id });
    }
    // What 0.6.0 brought: the list records, titles only, numbers in reverse (Forma 1 → #3 …), one fixed step.
    let n = 3;
    for (const r of accReviews) {
      // The same hash the sync gives the list record (sync.ts stable()): unchanged on the next read.
      const stable = (value: unknown) =>
        JSON.stringify(value, (_, item) =>
          item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : item,
        );
      const hash = createHash("sha256").update(stable(r)).digest("hex");
      await handle.db.insert(externalEntities).values({ connectionId: cid, kind: "review", externalId: r.id, payload: r, contentHash: hash, sourceUpdatedAt: new Date(r.updatedAt), sourceCreatedAt: new Date(r.createdAt) });
      const [row] = await handle.db.insert(reviews).values({ projectId: pid, number: n--, code: `ACC-REV-${r.id}`, name: r.name, note: "Autodesk ACC kaydı", createdBy: adminId }).returning();
      await handle.db.insert(workflowInstances).values({
        projectId: pid,
        kind: "review",
        template: { templateId: null, name: "Autodesk Review", steps: [{ name: "Autodesk incelemesi", assignees: [{ type: "user", id: adminId }], rule: "any", days: 0 }], finalOutcomes: {} },
        subjectType: "review",
        subjectId: row!.id,
        status: "running",
        startedBy: adminId,
      });
      await handle.db.insert(externalEntityLinks).values({ connectionId: cid, kind: "review", externalId: r.id, nativeType: "review", nativeId: row!.id });
    }
    await handle.db.update(autodeskConnections).set({ watermarks: { review: new Date().toISOString() } }).where(eq(autodeskConnections.id, cid));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => fakeAcc(input));
    calls.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("upgrades the reviews 0.6.0 brought in place on the next incremental sync (ACC's list unchanged)", async () => {
    await sync();
    // ACC's list said nothing new (same content), yet the old imports were read in full and upgraded.
    const [run] = await handle.db.select().from(integrationSyncRuns).where(eq(integrationSyncRuns.connectionId, cid));
    expect(run!.counts).toMatchObject({ changed_review: 0 });
    expect(calls.some((u) => u.pathname.endsWith("/17e862dd/progress"))).toBe(true);
    expect(await handle.db.select().from(reviews).where(eq(reviews.projectId, pid))).toHaveLength(3);
    const r = await reviewOf("17e862dd");
    expect(r.external).toMatchObject({ number: 2, status: "CLOSED", workflowName: "GLM-Onay", version: 3 });
    // Numbers in ACC's order now: ACC 1 → #1, ACC 2 → #2, ACC 3 → #3.
    expect([(await reviewOf("rev-1")).number, r.number, (await reviewOf("rev-3")).number]).toEqual([1, 2, 3]);
  });

  it("brings the step history, the people (members by e-mail, others by name) and the approval", async () => {
    const r = await reviewOf("17e862dd");
    const x = r.external!;
    expect(x.steps.map((s) => s.name)).toEqual(STEPS);
    expect(x.steps[1]).toMatchObject({ status: "COMPLETED", notes: "Kesitler uygun", actionBy: [{ userId: null, name: "Özgür Camoğlu" }] });
    expect(x.createdBy).toEqual({ userId: null, name: "Orhan DEMİR" });
    expect(x.approvedBy).toEqual({ userId: mertcanId, name: "Mertcan Sarı" });
    expect(x).toMatchObject({ approvedAt: "2026-11-28T18:30:39Z", finishedAt: "2026-11-28T18:30:40Z" });
    // No "Yönetici" as the starter on the list.
    const list = (await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/reviews`, headers: { cookie } })).json() as { id: string; startedByName: string; status: string }[];
    expect(list.find((l) => l.id === r.id)).toMatchObject({ startedByName: "Orhan DEMİR", status: "completed" });
    // Bound to the project's GLM template by name; its steps without assignees (nobody acts here).
    const [i] = await handle.db.select().from(workflowInstances).where(eq(workflowInstances.subjectId, r.id));
    expect(i!.template.name).toBe("GLM-Onay");
    expect(i!.template.steps.map((s) => s.name)).toEqual(STEPS);
    expect(i!.template.steps.every((s) => s.assignees.length === 0)).toBe(true);
    expect(i!.stepDueAt).toBeNull();
    expect((await reviewOf("rev-1")).external!.status).toBe("VOID");
    const [voided] = await handle.db.select().from(workflowInstances).where(eq(workflowInstances.subjectId, (await reviewOf("rev-1")).id));
    expect(voided!.status).toBe("cancelled");
  });

  it("an open review shows who is next and the due date, but nobody is notified or reminded", async () => {
    const open = (await reviewOf("rev-3")).external!;
    expect(open).toMatchObject({ currentStepName: "Onay", currentStepDueAt: "2026-11-27T14:33:00Z", nextActionBy: [{ userId: null, name: "Özgür Camoğlu" }] });
    expect(await runDueReminders(handle.db, new Date())).toEqual({ dueSoon: 0, overdue: 0 });
    expect(await handle.db.select().from(notifications)).toHaveLength(0);
  });

  it("lists the 14 files with their approval; awaited ones are linked when the file arrives", async () => {
    const r = await reviewOf("17e862dd");
    expect(r.external!.files).toHaveLength(14);
    expect(r.external!.waitingFiles).toBe(14);
    expect(r.external!.files[0]).toMatchObject({ name: "P2-01.dwg", approveStatus: "Approved", fileVersionId: null });
    // P2-02.pdf arrives with Autodesk'ten Getir.
    const obj = await storage.put(Readable.from([Buffer.from("%PDF")]), `projects/${pid}/files`);
    const [f] = await handle.db.insert(files).values({ projectId: pid, folderId, name: "P2-02.pdf" }).returning();
    const [v] = await handle.db.insert(fileVersions).values({ fileId: f!.id, version: 1, storageKey: obj.key, size: obj.size, sha256: "x" }).returning();
    await handle.db.insert(autodeskFileImports).values({
      connectionId: cid,
      projectId: pid,
      externalItemId: versions[1]!.itemUrn,
      externalVersionId: versions[1]!.urn,
      versionNumber: 1,
      name: "P2-02.pdf",
      targetFolderId: folderId,
      status: "done",
      fileId: f!.id,
      fileVersionId: v!.id,
    });
    expect(await bindWaitingReviews(handle.db, cid)).toBeGreaterThan(0);
    const after = await reviewOf("17e862dd");
    expect(after.external!.waitingFiles).toBe(13);
    expect(after.external!.files[1]!.fileVersionId).toBe(v!.id);
    const [rf] = await handle.db.select().from(reviewFiles).where(eq(reviewFiles.reviewId, after.id));
    expect(rf).toMatchObject({ fileVersionId: v!.id, finalStatus: "approved", sourceFolderId: folderId });
    const detail = (await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/reviews/${after.id}`, headers: { cookie } })).json();
    expect(detail).toMatchObject({ canAct: false, canCancel: false, fileCount: 1 });
  });

  it("a later sync updates the same records: no duplicates, numbers kept", async () => {
    const before = await handle.db.select().from(reviews).where(eq(reviews.projectId, pid));
    await sync();
    const after = await handle.db.select().from(reviews).where(eq(reviews.projectId, pid));
    expect(after).toHaveLength(3);
    expect(after.map((r) => [r.id, r.number]).sort()).toEqual(before.map((r) => [r.id, r.number]).sort());
    expect(await handle.db.select().from(reviewFiles)).toHaveLength(1);
  });
  it("a new ACC review: ACC's number unless SiteKeep holds it, full key, steps once each, people, copies and other versions", async () => {
    // A review made in SiteKeep holds #4; ACC's 4th review comes in, created by someone the sync never read.
    await handle.db.insert(reviews).values({ projectId: pid, number: 4, name: "SiteKeep'te açılan", createdBy: adminId });
    const [ayse] = await handle.db.insert(users).values({ email: "ayse@glm.test", name: "Ayşe Y.", passwordHash: "x" }).returning();
    await handle.db.insert(projectMembers).values({ projectId: pid, userId: ayse!.id });
    // The copy ACC made of K-01 is in SiteKeep (Seçerek Getir); K-02 is in SiteKeep linked to ACC at version 3.
    const put = async (name: string) => {
      const obj = await storage.put(Readable.from([Buffer.from(name)]), `projects/${pid}/files`);
      const [f] = await handle.db.insert(files).values({ projectId: pid, folderId, name }).returning();
      const [v] = await handle.db.insert(fileVersions).values({ fileId: f!.id, version: 1, storageKey: obj.key, size: obj.size, sha256: name }).returning();
      return { f: f!, v: v! };
    };
    const copy = await put("K-01.pdf");
    await handle.db.insert(autodeskFileImports).values({ connectionId: cid, projectId: pid, externalItemId: "urn:adsk.wipprod:dm.lineage:c0", externalVersionId: versions4[0]!.copiedFileVersionUrn!, versionNumber: 1, name: "K-01.pdf", targetFolderId: folderId, status: "done", fileId: copy.f.id, fileVersionId: copy.v.id });
    const other = await put("K-02.dwg");
    await handle.db.insert(externalEntityLinks).values({ connectionId: cid, kind: "document", externalId: versions4[1]!.itemUrn, nativeType: "file", nativeId: other.f.id, metadata: { versionId: "urn:adsk.wipprod:fs.file:vf.g1?version=3", versionNumber: 3 } });
    accReviews.push({
      id: REV4,
      sequenceId: 4,
      name: "K blok sunumu",
      status: "OPEN",
      workflowId: WF,
      currentStepId: "s1",
      currentStepDueDate: "2026-11-30T10:00:00Z",
      createdBy: person("AYSE", "Ayşe Yılmaz"),
      nextActionBy: { claimedBy: [person("OZGUR", "Özgür Camoğlu")], candidates: { users: [], roles: [], companies: [] } },
      createdAt: "2026-11-27T08:00:00Z",
      updatedAt: "2026-11-27T10:00:00Z",
    } as (typeof accReviews)[number]);
    await sync();
    expect(calls.some((u) => u.pathname.endsWith("/construction/admin/v1/projects/acc-1/users"))).toBe(true);
    const r = await reviewOf(REV4);
    // #4 is SiteKeep's: the next free number, ACC's number beside it; the key is the whole ACC id.
    expect(r).toMatchObject({ number: 5, code: `ACC-REV-${REV4}`, createdBy: ayse!.id });
    expect(r.external).toMatchObject({ number: 4, createdBy: { userId: ayse!.id, name: "Ayşe Yılmaz" }, currentStepName: "İnceleme", nextActionBy: [{ userId: null, name: "Özgür Camoğlu" }] });
    // The history keeps the step sent back; the workflow has each step once, the current one by ACC's step id.
    expect(r.external!.steps.map((s) => s.name)).toEqual(["Başlatan", "İnceleme", "Onay", "İnceleme"]);
    expect(r.external!.steps[2]).toMatchObject({ status: "REJECTED", notes: "Geri gönderildi" });
    const [i] = await handle.db.select().from(workflowInstances).where(eq(workflowInstances.subjectId, r.id));
    expect(i!.template.steps.map((s) => s.name)).toEqual(STEPS);
    expect(i).toMatchObject({ stepIndex: 1, status: "running", templateId: expect.any(String) });
    // Files: the approval copy, the same ACC file in another version, one awaited.
    expect(r.external!.files.map((f) => [f.name, f.fileVersionId, f.match, f.linkedVersion])).toEqual([
      ["K-01.pdf", copy.v.id, "copy", 1],
      ["K-02.dwg", other.v.id, "item", 1],
      ["K-03.xlsx", null, null, null],
    ]);
    expect(r.external!.waitingFiles).toBe(1);
    expect((await handle.db.select().from(reviewFiles).where(eq(reviewFiles.reviewId, r.id))).map((x) => x.fileVersionId).sort()).toEqual([copy.v.id, other.v.id].sort());
    // The other imported reviews keep ACC's numbers; another sync changes nothing.
    expect([(await reviewOf("rev-1")).number, (await reviewOf("17e862dd")).number, (await reviewOf("rev-3")).number]).toEqual([1, 2, 3]);
    await sync();
    expect(await handle.db.select().from(reviews).where(eq(reviews.projectId, pid))).toHaveLength(5);
    expect((await reviewOf(REV4)).number).toBe(5);
  });
});
