/**
 * OCR of scanned PDFs for search (issue #191 B8): a page without a text layer is read by Tesseract in
 * the bulk lane, its text lands in version_texts at its page ("s. N"), results show the OCR badge;
 * the job is idempotent, re-reading the PDF keeps the OCR text, limits and switches give a clear
 * status, and project administrators start the backfill of existing PDFs.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { fileVersions, files, jobs, users, versionOcr, versionTexts } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { queuePreview } from "../../src/previews/service.js";
import { PDF_OCR_JOB, queuePdfOcr } from "../../src/previews/search-ocr.js";

let handle: DbHandle;
let app: FastifyInstance;
let queue: JobQueue;
let dataDir: string;
const PW = "Sifre-1234567";
const FONT = path.resolve(__dirname, "../../assets/fonts/LiberationSans-Regular.ttf");

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-searchocr-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  queue = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs: queue });
  await handle.db.insert(users).values({ email: "admin@ocr.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env.SITEKEEP_SEARCH_OCR;
  delete process.env.SITEKEEP_SEARCH_OCR_MAX_PAGES;
});

/** A page with a text layer, then `scans` pages that are images of text (no text layer). Small pages: quick OCR. */
async function scannedPdf(scans: string[]): Promise<Buffer> {
  GlobalFonts.registerFromPath(FONT, "SearchScan");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([420, 200]).drawText("Kapak sayfasi", { x: 40, y: 120, size: 18, font });
  const scale = 200 / 72;
  for (const text of scans) {
    const canvas = createCanvas(Math.round(420 * scale), Math.round(200 * scale));
    const g = canvas.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#000000";
    g.font = `${22 * scale}px SearchScan`;
    g.fillText(text, 30 * scale, 100 * scale);
    const image = await doc.embedPng(canvas.toBuffer("image/png"));
    doc.addPage([420, 200]).drawImage(image, { x: 0, y: 0, width: 420, height: 200 });
  }
  return Buffer.from(await doc.save());
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    upload: async (url: string, name: string, data: Buffer) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return res.json();
    },
  };
}

describe("OCR of scanned PDFs for search", () => {
  let admin: ReturnType<typeof api>, member: ReturnType<typeof api>;
  let pid = "", root = "";
  const P = () => `/projects/${pid}`;
  const versionOf = async (name: string) =>
    (await handle.db.select({ id: fileVersions.id }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(eq(files.name, name)))[0]!.id;
  const ocrRow = async (vid: string) => (await handle.db.select().from(versionOcr).where(eq(versionOcr.versionId, vid)))[0];
  const upload = async (name: string, data: Buffer) => {
    const up = await admin.upload(`${P()}/folders/${root}/files`, name, data);
    expect(up.results?.[0]?.fileId, JSON.stringify(up)).toBeTruthy();
    return versionOf(name);
  };

  it("reads the scanned page in the bulk lane: page marker, OCR badge", async () => {
    admin = api(await login("admin@ocr.test"));
    await admin.post("/users", { email: "uye@ocr.test", name: "Üye", password: PW });
    const p = await admin.post("/projects", { code: "OCR", name: "Taramalar" });
    pid = p.body.id;
    root = p.body.rootFolderId;
    await admin.post(`${P()}/members`, { email: "uye@ocr.test" });
    member = api(await login("uye@ocr.test"));

    const vid = await upload("Taranmis rapor.pdf", await scannedPdf(["ISTASYON KOLON DONATISI"]));
    await queue.drain();
    const row = await ocrRow(vid);
    expect(row).toMatchObject({ status: "done", reason: null, scannedPages: 1 });
    expect(row!.pageTexts["2"]).toMatch(/KOLON/);
    expect(row!.confidence).toBeGreaterThan(0.5);
    const [text] = await handle.db.select().from(versionTexts).where(eq(versionTexts.versionId, vid));
    expect(text!.content).toMatch(/^Kapak sayfasi\n\f\n.*DONATISI/s);

    const r = await admin.get(`${P()}/search?q=donatisi`);
    expect(r.status).toBe(200);
    expect(r.body.results).toHaveLength(1);
    expect(r.body.results[0]).toMatchObject({ name: "Taranmis rapor.pdf", page: 2, ocr: true, matchedIn: ["content"] });
    // A match on the text layer page is not marked.
    const cover = (await admin.get(`${P()}/search?q=kapak`)).body.results[0];
    expect(cover).toMatchObject({ page: 1 });
    expect(cover.ocr).toBeUndefined();
  });

  it("is idempotent: a second job and reading the PDF again keep the OCR text without OCR", async () => {
    const vid = await versionOf("Taranmis rapor.pdf");
    const before = await ocrRow(vid);
    // Not queued again while it has a result.
    expect(await queuePdfOcr(handle.db, queue, vid, pid)).toBe(false);
    await handle.db.insert(jobs).values({ kind: PDF_OCR_JOB, payload: { versionId: vid } });
    await queue.drain();
    expect((await ocrRow(vid))!.updatedAt).toEqual(before!.updatedAt);
    // The text preview runs again (e.g. a rebuild): the OCR text is put back, no OCR job is queued.
    await queuePreview(handle.db, queue, vid, "text");
    await queue.drain();
    const [text] = await handle.db.select().from(versionTexts).where(eq(versionTexts.versionId, vid));
    expect(text!.content).toMatch(/DONATISI/);
    expect((await ocrRow(vid))!.updatedAt).toEqual(before!.updatedAt);
    const ocrJobs = await handle.db.select().from(jobs).where(eq(jobs.kind, PDF_OCR_JOB));
    expect(ocrJobs.every((j) => j.status === "done")).toBe(true);
  });

  it("stops at the page limit with a partial status, and skips large files and when OCR is off", async () => {
    process.env.SITEKEEP_SEARCH_OCR_MAX_PAGES = "1";
    const two = await upload("Iki tarama.pdf", await scannedPdf(["BIRINCI TARAMA", "IKINCI TARAMA"]));
    await queue.drain();
    expect(await ocrRow(two)).toMatchObject({ status: "partial", reason: "page_limit", scannedPages: 2 });
    expect(Object.keys((await ocrRow(two))!.pageTexts)).toEqual(["2"]);

    // Too large (the stored size is checked before the file is read).
    const big = await upload("Buyuk tarama.pdf", await scannedPdf(["BUYUK"]));
    await handle.db.delete(versionOcr).where(eq(versionOcr.versionId, big));
    await handle.db.update(fileVersions).set({ size: 900 * 1024 * 1024 }).where(eq(fileVersions.id, big));
    await queuePdfOcr(handle.db, queue, big, pid);
    await queue.drain();
    expect(await ocrRow(big)).toMatchObject({ status: "skipped", reason: "too_large" });

    process.env.SITEKEEP_SEARCH_OCR = "off";
    const off = await upload("Kapali tarama.pdf", await scannedPdf(["KAPALI"]));
    await queue.drain();
    expect(await ocrRow(off)).toMatchObject({ status: "skipped", reason: "disabled" });
  });

  it("lets project administrators start the backfill of existing PDFs", async () => {
    // An existing scan from before OCR: no OCR row.
    const vid = await versionOf("Kapali tarama.pdf");
    await handle.db.delete(versionOcr).where(eq(versionOcr.versionId, vid));
    expect((await member.post(`${P()}/search/ocr`)).status).toBe(403);
    expect((await member.get(`${P()}/search/ocr`)).status).toBe(403);
    const started = await admin.post(`${P()}/search/ocr`);
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ enabled: true, limits: { pages: 50, megabytes: 200, seconds: 900 } });
    await queue.drain();
    expect(await ocrRow(vid)).toMatchObject({ status: "done" });
    const summary = (await admin.get(`${P()}/search/ocr`)).body;
    expect(summary.counts).toMatchObject({ done: 2, partial: 1, skipped: 1 });
    expect(summary.pages).toBe(3);
    // Nothing left to queue: a second run finds no candidates.
    await admin.post(`${P()}/search/ocr`);
    await queue.drain();
    expect((await ocrRow(vid))!.status).toBe("done");
  });
});
