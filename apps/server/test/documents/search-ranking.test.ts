/**
 * Document search ranking and query checks (#191, Hasan's test of 29.11): a document code finds its
 * drawing first, codes are one term ("K-401 OR K-301" finds two drawings, not every "K" and "401"),
 * "-word" is NOT, a query that cannot be read is a 400 instead of every file, and "group by document
 * code" lists the PDF and the DWG of one document once.
 *
 * Runs on PGlite; SEARCH_TEST_DATABASE_URL=postgres://… runs the same against an empty PostgreSQL.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { fileVersions, files, users, versionTexts } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let cookie = "";
let pid = "";
let folderId = "";
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-search-rank-"));
  handle = await openDb(process.env.SEARCH_TEST_DATABASE_URL || "memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@rank.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@rank.test", password: PW } });
  cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function upload(name: string, text?: string, uploadedAt?: string) {
  const form = new FormData();
  form.append("file", new Blob([`${name} içerik`]), name);
  const req = new Request("http://x", { method: "POST", body: form });
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${pid}/folders/${folderId}/files`,
    headers: { cookie, "content-type": req.headers.get("content-type")! },
    payload: Buffer.from(await req.arrayBuffer()),
  });
  const fileId = res.json().results[0].fileId as string;
  const [v] = await handle.db.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
  if (uploadedAt) await handle.db.update(fileVersions).set({ uploadedAt: new Date(uploadedAt) }).where(eq(fileVersions.id, v!.id));
  if (text) await handle.db.insert(versionTexts).values({ versionId: v!.id, projectId: pid, source: "pdf", content: text });
  return fileId;
}

const search = async (qs: Record<string, string>) => {
  const r = await call("GET", `/projects/${pid}/search?${new URLSearchParams(qs)}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { results: any[]; total: number };
};
const order = async (qs: Record<string, string>) => (await search(qs)).results.map((x) => x.name as string);

describe("Document search ranking (#191, 29.11)", () => {
  it("sets up drawings named by code and a report that refers to them", async () => {
    const p = await call("POST", "/projects", { code: "RANK", name: "Sıralama" });
    pid = p.body.id;
    folderId = (await call("POST", `/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name: "Çizimler" })).body.id;
    // Newer files first in a tie: the report and K-101 / K-501 are newest, so only the ranking puts K-401 on top.
    await upload("S02-000-10-01-25-2D-K-401-A.pdf", "Kesit K-401 kolon detayları", "2026-01-01T09:00:00Z");
    await upload("S02-000-10-01-25-2D-K-401-A.dwg", undefined, "2026-01-01T10:00:00Z");
    await upload("S02-000-10-01-25-2D-K-301-A.pdf", undefined, "2026-01-02T09:00:00Z");
    await upload("S02-000-10-01-25-2D-K-101-A.pdf", "Bkz. S02-000-10-01-25-2D-K-401-A paftası", "2026-03-01T09:00:00Z");
    await upload("S02-000-10-01-25-2D-K-501-A.pdf", "K 401 aks ölçüsü ve S02 notu", "2026-03-02T09:00:00Z");
    await upload("2D-K-40 Toplantı notu.docx", "2D K 40 sayılı karar", "2026-03-03T09:00:00Z");
    // A document code registered for the drawing (the normalised name, without the extension).
    await handle.db.update(files).set({ documentCode: "S02-000-10-01-25-2D-K-301-A" }).where(eq(files.name, "S02-000-10-01-25-2D-K-301-A.pdf"));
  });

  it("puts the file whose code or name equals the query first, then the files that name it", async () => {
    const r = await order({ q: "S02-000-10-01-25-2D-K-401-A" });
    expect(r.slice(0, 2).sort()).toEqual(["S02-000-10-01-25-2D-K-401-A.dwg", "S02-000-10-01-25-2D-K-401-A.pdf"]);
    // K-101 names it in its text: found, below. K-501 holds "K 401" and "S02" but not the code.
    expect(r).toEqual([...r.slice(0, 2), "S02-000-10-01-25-2D-K-101-A.pdf"]);
    expect((await order({ q: "S02-000-10-01-25-2D-K-301-A" }))[0]).toBe("S02-000-10-01-25-2D-K-301-A.pdf");
  });

  it("finds codes as one term: K-401 OR K-301 is two drawings plus the texts naming them", async () => {
    const r = await order({ q: "K-401 OR K-301" });
    expect(r.slice(0, 3).sort()).toEqual(["S02-000-10-01-25-2D-K-301-A.pdf", "S02-000-10-01-25-2D-K-401-A.dwg", "S02-000-10-01-25-2D-K-401-A.pdf"]);
    // Name matches before content matches; the separator may differ in the text ("K 401").
    expect(r.slice(3).sort()).toEqual(["S02-000-10-01-25-2D-K-101-A.pdf", "S02-000-10-01-25-2D-K-501-A.pdf"]);
    expect(await order({ q: "K-401 OR K-301", content: "0" })).toHaveLength(3);
  });

  it("ranks a wildcard code by name before a document that only mentions it", async () => {
    const r = await order({ q: "2D-K-40*" });
    expect(r[0]).toBe("2D-K-40 Toplantı notu.docx"); // the name starts with it
    expect(r.slice(1, 3).sort()).toEqual(["S02-000-10-01-25-2D-K-401-A.dwg", "S02-000-10-01-25-2D-K-401-A.pdf"]);
  });

  it("reads -word as NOT", async () => {
    const all = await order({ q: "K-401", content: "0" });
    expect(all).toHaveLength(2);
    expect(await order({ q: "K-401 -dwg", content: "0" })).toEqual(["S02-000-10-01-25-2D-K-401-A.pdf"]);
    expect(await order({ q: 'K-401 -"A.dwg"', content: "0" })).toEqual(["S02-000-10-01-25-2D-K-401-A.pdf"]);
  });

  it("refuses a query it cannot read instead of returning every file", async () => {
    for (const q of ["AND", "((", "K-401 OR", "NOT", "()", "a ) b", "*"]) {
      const r = await call("GET", `/projects/${pid}/search?${new URLSearchParams({ q })}`);
      expect(r.status, q).toBe(400);
      expect(r.body.message, q).toMatch(/Sorgu anlaşılamadı|could not be understood/);
    }
  });

  it("groups the formats of one document under the best match", async () => {
    const r = await search({ q: "K-401", group: "1", content: "0" });
    expect(r.total).toBe(1);
    expect(r.results).toHaveLength(1);
    const facets = await call("GET", `/projects/${pid}/search/facets?${new URLSearchParams({ q: "K-401", group: "1", content: "0" })}`);
    expect(facets.body.total).toBe(1);
    const [hit] = r.results;
    expect([hit.name, ...hit.siblings.map((s: any) => s.name)].sort()).toEqual(["S02-000-10-01-25-2D-K-401-A.dwg", "S02-000-10-01-25-2D-K-401-A.pdf"]);
    expect(hit.siblings[0]).toMatchObject({ folderPath: expect.any(String), versionId: expect.any(String) });
    // Without a query too (filters only), and paging counts documents.
    const all = await search({ ext: "pdf,dwg", group: "1" });
    expect(all.total).toBe(4);
    const page = await search({ ext: "pdf,dwg", group: "1", limit: "2", offset: "2" });
    expect(page.results).toHaveLength(2);
    expect(page.total).toBe(4);
  });
});
