/**
 * Forma sync without needless work (Connect 0.6.0): repeated requests join the run already queued or
 * running; issues and forms are read with their updatedAt filters, the other kinds in full but unchanged
 * records are not written again; records a moved or imported project already holds are linked, not
 * created twice; "Hepsini yeniden getir" forces a full pass; the progress says what changed and what not.
 * Autodesk is a fake behind fetch.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { encryptSecret } from "../../../src/core/platform/secrets.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { issues, reviews, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { autodeskConnections, externalEntities, externalEntityLinks, integrationSyncRuns } from "@sitekeephq/sitekeep-ee-connect/internal/schema-tables.js";
import { enqueueAutodeskSync, runCovers, syncProgress } from "@sitekeephq/sitekeep-ee-connect/internal/autodesk/sync.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** What the fake ACC holds; `formsFilter`: whether the Forms API accepts updatedAfter. */
const acc = {
  issues: [] as Record<string, unknown>[],
  reviews: [] as Record<string, unknown>[],
  forms: [] as Record<string, unknown>[],
  formsFilter: true,
};
const calls: URL[] = [];
let formSeq = 0;

function fakeAcc(input: unknown): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  calls.push(url);
  const p = url.pathname;
  if (p.endsWith("/issues")) {
    const since = url.searchParams.get("filter[updatedAt]")?.replace(/\.\.$/, "");
    return json({ results: acc.issues.filter((i) => !since || String(i.updatedAt) >= since), pagination: { hasMore: false } });
  }
  if (p.endsWith("/reviews")) return json({ results: acc.reviews, pagination: { hasMore: false } });
  // Connect 0.7.0 (#208): each review's step history and files.
  if (/\/reviews\/[^/]+\/(progress|versions)$/.test(p)) return json({ results: [], pagination: { hasMore: false } });
  if (p.endsWith("/forms")) {
    if (url.searchParams.has("updatedAfter") && !acc.formsFilter) return json({ detail: "bad filter" }, 400);
    const since = url.searchParams.get("updatedAfter");
    return json({ data: acc.forms.filter((f) => !since || String(f.updatedAt) >= since), pagination: { hasMore: false } });
  }
  // Connect 0.8.0: issue comments are read, and custom fields are matched to ACC's attribute definitions.
  if (/\/issues\/[^/]+\/comments$/.test(p) || p.endsWith("/issue-attribute-definitions")) return json({ results: [], pagination: { hasMore: false } });
  return json({ message: `unexpected ${p}` }, 500);
}

describe("Forma sync: coalescing and incremental reads", () => {
  const key = Buffer.alloc(32, 12);
  let handle: DbHandle;
  let app: FastifyInstance;
  let jobs: JobQueue;
  let dataDir: string;
  let cookie: string;
  let pid: string;

  const call = (method: "GET" | "POST", url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });
  const runs = async (cid: string) => handle.db.select().from(integrationSyncRuns).where(eq(integrationSyncRuns.connectionId, cid));
  const issue = (id: string, title: string, updatedAt: string, createdAt = "2026-10-01T08:00:00.000Z") => ({ id, title, status: "open", updatedAt, createdAt });

  async function connection(syncKinds: ("issue" | "review" | "form")[] = ["issue", "review", "form"]) {
    await handle.db.delete(autodeskConnections);
    const [c] = await handle.db
      .insert(autodeskConnections)
      .values({
        projectId: pid,
        clientId: "client",
        externalProjectId: "b.acc-1",
        externalHubId: "b.hub",
        region: "US",
        regionSource: "detected",
        accessTokenEnc: encryptSecret(key, "access"),
        refreshTokenEnc: encryptSecret(key, "refresh"),
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        status: "ready",
        enabled: true,
        syncKinds,
      })
      .returning();
    return c!;
  }

  async function sync(cid: string, full = false) {
    const run = await enqueueAutodeskSync(handle.db, jobs, cid, "manual", { full });
    await jobs.drain();
    return (await handle.db.select().from(integrationSyncRuns).where(eq(integrationSyncRuns.id, run!.id)))[0]!;
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-autodesk-incremental-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dataDir, "storage"));
    jobs = new JobQueue(handle.db, storage);
    app = await buildApp({ db: handle.db, storage, jobs, secretKey: key });
    await handle.db.insert(users).values({ email: "admin@inc.test", name: "Admin", passwordHash: await hashPassword("Sifre-1234567"), isAdmin: true });
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@inc.test", password: "Sifre-1234567" } });
    cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
    pid = (await call("POST", "/projects", { code: "INC", name: "Incremental", template: "empty" })).json().id;
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => fakeAcc(input));
    calls.length = 0;
    acc.issues = [issue("i-1", "Çatlak", "2026-11-01T10:00:00.000Z"), issue("i-2", "Sızıntı", "2026-11-01T10:00:00.000Z")];
    acc.reviews = [{ id: "r-1", name: "Mimari", displayId: "7", status: "open" }];
    // A new form number per test: the forms brought by an earlier test stay in the project (Field numbers are unique).
    formSeq++;
    acc.forms = [{ id: `f-${formSeq}`, displayId: String(formSeq), status: "open", updatedAt: "2026-11-01T10:00:00.000Z" }];
    acc.formsFilter = true;
    await handle.db.delete(issues).where(eq(issues.projectId, pid));
    await handle.db.delete(reviews).where(eq(reviews.projectId, pid));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("knows when a run already covers a request", () => {
    expect(runCovers(null, false, ["issue", "form"], false)).toBe(true);
    expect(runCovers(["issue"], false, ["issue"], false)).toBe(true);
    expect(runCovers(["issue"], false, ["issue", "form"], false)).toBe(false);
    expect(runCovers(null, false, ["issue"], true)).toBe(false);
    expect(runCovers(["issue"], true, ["issue"], false)).toBe(true);
  });

  it("joins repeated requests to the run already queued, widening it when they ask for more", async () => {
    const c = await connection();
    const first = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual", { kinds: ["issue"] });
    const again = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual", { kinds: ["issue"] });
    const scheduled = await enqueueAutodeskSync(handle.db, jobs, c.id, "scheduled");
    expect(again).toMatchObject({ id: first!.id, coalesced: true });
    // The scheduler wants every chosen kind: the queued run reads them all now, still one run.
    expect(scheduled).toMatchObject({ id: first!.id, coalesced: true });
    const [only] = await runs(c.id);
    expect((await runs(c.id)).length).toBe(1);
    expect(only!.kinds).toEqual(["issue", "review", "form"]);
    // Three clicks on Hepsini Getir in a row: one run.
    await Promise.all([1, 2, 3].map(() => call("POST", `/projects/${pid}/integrations/autodesk/${c.id}/records`, { kinds: ["issue"] })));
    expect((await runs(c.id)).length).toBe(1);
    const full = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual", { full: true });
    expect(full).toMatchObject({ id: first!.id, coalesced: true, full: true });
    await jobs.drain();
    expect((await runs(c.id)).map((r) => r.status)).toEqual(["done"]);
  });

  it("joins a request to a running run that covers it", async () => {
    const c = await connection();
    const first = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual");
    await handle.db.update(integrationSyncRuns).set({ status: "running" }).where(eq(integrationSyncRuns.id, first!.id));
    expect(await enqueueAutodeskSync(handle.db, jobs, c.id, "scheduled", { kinds: ["issue"] })).toMatchObject({ id: first!.id, coalesced: true });
    // A full pass is not covered by a running incremental one: it queues after it.
    const full = await enqueueAutodeskSync(handle.db, jobs, c.id, "manual", { full: true });
    expect(full!.id).not.toBe(first!.id);
    expect(full!.coalesced).toBeUndefined();
  });

  it("reads issues and forms since the last sync, skips unchanged records of the others and leaves their CDE records alone", async () => {
    const c = await connection();
    const first = await sync(c.id);
    expect(first.status, String(first.error)).toBe("done");
    expect(first.counts).toMatchObject({ issue: 2, changed_issue: 2, unchanged_issue: 0, review: 1, changed_review: 1 });
    const [mine] = await handle.db.select().from(issues).where(and(eq(issues.projectId, pid), eq(issues.title, "Çatlak")));
    // A CDE user changes the brought issue; nothing changed in ACC.
    await handle.db.update(issues).set({ priority: "critical" }).where(eq(issues.id, mine!.id));

    calls.length = 0;
    acc.issues[1] = issue("i-2", "Sızıntı (onarıldı)", "2099-01-01T00:00:00.000Z");
    const second = await sync(c.id);
    const issueCall = calls.find((u) => u.pathname.endsWith("/issues"))!;
    expect(issueCall.searchParams.get("filter[updatedAt]")).toMatch(/\.\.$/);
    expect(calls.find((u) => u.pathname.endsWith("/forms"))!.searchParams.get("updatedAfter")).toBeTruthy();
    // Only the changed issue came and was written; the review was read in full but is unchanged.
    expect(second.counts).toMatchObject({ issue: 2, changed_issue: 1, unchanged_issue: 1, review: 1, changed_review: 0, unchanged_review: 1, changed_form: 0 });
    const [kept] = await handle.db.select().from(issues).where(eq(issues.id, mine!.id));
    expect(kept!.priority).toBe("critical");
    expect(await handle.db.select().from(issues).where(and(eq(issues.projectId, pid), eq(issues.title, "Sızıntı (onarıldı)")))).toHaveLength(1);

    // The progress says it plainly.
    const progress = await syncProgress(handle.db, c.id, c.syncKinds);
    expect(progress!.steps.find((s) => s.kind === "review")).toMatchObject({ changed: 0, unchanged: 1 });
    expect(progress!.steps.find((s) => s.kind === "issue")).toMatchObject({ changed: 1, unchanged: 1 });
  });

  it("reads forms in full when the Forms API refuses the filter", async () => {
    const c = await connection(["form"]);
    await sync(c.id);
    acc.formsFilter = false;
    calls.length = 0;
    const run = await sync(c.id);
    expect(run.status, String(run.error)).toBe("done");
    const formCalls = calls.filter((u) => u.pathname.endsWith("/forms"));
    expect(formCalls.map((u) => u.searchParams.has("updatedAfter"))).toEqual([true, false]);
    expect(run.counts).toMatchObject({ form: 1, changed_form: 0, unchanged_form: 1 });
  });

  it("links the records a moved or imported project already holds instead of creating them again", async () => {
    const c = await connection(["issue", "review"]);
    const [admin] = await handle.db.select().from(users).where(eq(users.email, "admin@inc.test"));
    // What the import brought: the issue (same title, type and creation time) and the review (its ACC code), no links.
    await handle.db.insert(issues).values({
      projectId: pid,
      number: 1,
      title: "Çatlak",
      type: "Issue · Autodesk",
      status: "open",
      priority: "high",
      createdBy: admin!.id,
      createdAt: new Date("2026-10-01T08:00:00.000Z"),
      updatedAt: new Date("2026-11-05T00:00:00.000Z"),
    });
    await handle.db.insert(reviews).values({ projectId: pid, number: 1, code: "ACC-REV-7", name: "Mimari", createdBy: admin!.id });
    const run = await sync(c.id);
    expect(run.status, String(run.error)).toBe("done");
    const rows = await handle.db.select().from(issues).where(eq(issues.projectId, pid));
    expect(rows.map((r) => r.title).sort()).toEqual(["Sızıntı", "Çatlak"].sort());
    // Newer in CDE than in ACC: left as it is.
    expect(rows.find((r) => r.title === "Çatlak")!.priority).toBe("high");
    expect(await handle.db.select().from(reviews).where(eq(reviews.projectId, pid))).toHaveLength(1);
    const links = await handle.db.select().from(externalEntityLinks).where(eq(externalEntityLinks.connectionId, c.id));
    expect(links.filter((l) => l.metadata.adopted).map((l) => l.externalId).sort()).toEqual(["i-1", "r-1"]);
  });

  it("Hepsini yeniden getir reads without filters and projects every record again", async () => {
    const c = await connection(["issue"]);
    await sync(c.id);
    const [mine] = await handle.db.select().from(issues).where(and(eq(issues.projectId, pid), eq(issues.title, "Çatlak")));
    await handle.db.update(issues).set({ title: "Yerelde değişti" }).where(eq(issues.id, mine!.id));
    calls.length = 0;
    const res = await call("POST", `/projects/${pid}/integrations/autodesk/${c.id}/records`, { kinds: ["issue"], full: true });
    expect(res.json()).toMatchObject({ queued: true, coalesced: false });
    await jobs.drain();
    expect(calls.find((u) => u.pathname.endsWith("/issues"))!.searchParams.has("filter[updatedAt]")).toBe(false);
    const [again] = await handle.db.select().from(issues).where(eq(issues.id, mine!.id));
    expect(again!.title).toBe("Çatlak");
    const [run] = (await runs(c.id)).filter((r) => r.full);
    expect(run!.status).toBe("done");
    expect(await handle.db.select().from(externalEntities).where(eq(externalEntities.connectionId, c.id))).toHaveLength(2);
  });
});
