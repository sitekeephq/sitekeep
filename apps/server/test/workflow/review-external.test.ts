// Reviews brought from another system (reviews.external; Connect: ACC Reviews, issue #208): read-only, no
// reminders, not a task of anyone here; visible to project administrators and to the members named on it;
// the list and detail carry the source's people, steps, files and number.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { ReviewExternalInfo } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { notifications, reviews, users, workflowInstances } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { runDueReminders } from "../../src/workflow/reminders.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const PW = "Sifre-1234567";
const cookies: Record<string, string> = {};
let pid: string;
let rid: string;
let namedId: string;

const call = (who: string, method: "GET" | "POST", url: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1${url}`, headers: { cookie: cookies[who]!, "accept-language": "en" }, ...(payload ? { payload: payload as object } : {}) });

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-review-ext-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  const hash = await hashPassword(PW);
  const rows = await handle.db
    .insert(users)
    .values([
      { email: "admin@ext.test", name: "Admin", passwordHash: hash, isAdmin: true },
      { email: "named@ext.test", name: "Özgür Camoğlu", passwordHash: hash },
      { email: "other@ext.test", name: "Other", passwordHash: hash },
    ])
    .returning();
  namedId = rows[1]!.id;
  for (const email of ["admin@ext.test", "named@ext.test", "other@ext.test"]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
    cookies[email] = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  }
  pid = (await call("admin@ext.test", "POST", "/projects", { code: "EXT", name: "Ext", template: "empty" })).json().id;
  for (const email of ["named@ext.test", "other@ext.test"]) await call("admin@ext.test", "POST", `/projects/${pid}/members`, { email, isProjectAdmin: false });
  const external: ReviewExternalInfo = {
    provider: "autodesk",
    sourceId: "17e862dd",
    number: 3,
    status: "OPEN",
    workflowName: "GLM-Onay",
    createdBy: { userId: null, name: "Orhan DEMİR" },
    approvedBy: null,
    approvedAt: null,
    finishedAt: null,
    nextActionBy: [{ userId: namedId, name: "Özgür Camoğlu" }],
    currentStepName: "Onay",
    currentStepDueAt: "2026-11-27T14:33:00.000Z",
    steps: [{ name: "Başlatan", status: "COMPLETED", actionBy: [{ userId: null, name: "Orhan DEMİR" }], claimedBy: [], candidates: [], endTime: "2026-11-26T08:00:00.000Z", dueDate: null, notes: null }],
    files: [{ name: "P2.pdf", itemId: "urn:item", versionId: "urn:ver", versionNumber: 2, approveStatus: null, fileVersionId: null }],
    waitingFiles: 1,
    version: 2,
    syncedAt: "2026-11-28T10:00:00.000Z",
  };
  const [admin] = await handle.db.select().from(users).where(eq(users.email, "admin@ext.test"));
  const [r] = await handle.db.insert(reviews).values({ projectId: pid, number: 1, code: "ACC-REV-17e862dd", name: "P2 Tüneli", createdBy: admin!.id, external }).returning();
  rid = r!.id;
  // Even with a due date and assignees on the instance, an imported review is never reminded.
  await handle.db.insert(workflowInstances).values({
    projectId: pid,
    kind: "review",
    template: { templateId: null, name: "GLM-Onay", steps: [{ name: "Onay", assignees: [{ type: "user", id: namedId }], rule: "any", days: 1 }], finalOutcomes: {} },
    subjectType: "review",
    subjectId: rid,
    stepIndex: 0,
    status: "running",
    stepDueAt: new Date(Date.now() - 3600_000),
    startedBy: admin!.id,
  });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("imported reviews", () => {
  it("are listed with the source's starter, number and due date, and shown to the members named on them", async () => {
    const list = (await call("admin@ext.test", "GET", `/projects/${pid}/reviews`)).json();
    expect(list[0]).toMatchObject({ number: 1, startedByName: "Orhan DEMİR", external: { number: 3, status: "OPEN" }, myTurn: false });
    expect((await call("named@ext.test", "GET", `/projects/${pid}/reviews/${rid}`)).statusCode).toBe(200);
    expect((await call("other@ext.test", "GET", `/projects/${pid}/reviews/${rid}`)).statusCode).toBe(404);
    const detail = (await call("named@ext.test", "GET", `/projects/${pid}/reviews/${rid}`)).json();
    expect(detail).toMatchObject({ canAct: false, canCancel: false, canReassign: false, external: { waitingFiles: 1 } });
  });

  it("are read-only: no answer, cancel or reassign", async () => {
    const submit = await call("named@ext.test", "POST", `/projects/${pid}/reviews/${rid}/submit`, { files: [{ reviewFileId: rid, outcome: "approved" }] });
    expect(submit.statusCode).toBe(409);
    expect(submit.body).toMatch(/read-only/);
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/cancel`, {})).statusCode).toBe(409);
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/reassign`, { assignees: [{ type: "user", id: namedId }] })).statusCode).toBe(409);
  });

  it("take none of the review page's actions (#207): previous step, files, markups", async () => {
    const detail = (await call("admin@ext.test", "GET", `/projects/${pid}/reviews/${rid}`)).json();
    expect(detail).toMatchObject({ canReturn: false, canEditFiles: false, canMarkup: false });
    const uuid = "00000000-0000-4000-8000-000000000000";
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/return`, {})).statusCode).toBe(409);
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/files`, { versionIds: [uuid] })).statusCode).toBe(409);
    const shapes = [{ type: "stamp", color: "#d92d20", width: 2, at: [10, 10], stamp: "approved", note: "", size: 12 }];
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/markups`, { versionId: uuid, page: 1, shapes })).statusCode).toBe(409);
    expect((await call("admin@ext.test", "POST", `/projects/${pid}/reviews/${rid}/markups/${uuid}/release`, {})).statusCode).toBe(409);
    expect((await call("admin@ext.test", "GET", `/projects/${pid}/reviews/${rid}/markups`)).json()).toEqual([]);
  });

  it("never remind or appear as anyone's task", async () => {
    expect(await runDueReminders(handle.db, new Date())).toEqual({ dueSoon: 0, overdue: 0 });
    expect(await handle.db.select().from(notifications)).toHaveLength(0);
    const tasks = (await call("named@ext.test", "GET", "/my-tasks")).json() as { link?: string }[];
    expect(tasks.filter((x) => String(x.link ?? "").includes(rid))).toEqual([]);
  });
});
