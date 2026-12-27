/**
 * Viewing a shared file without downloading it (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * POST /public/shares/preview and GET /public/shares/view/:ticket go through the same token checks as a
 * download (expiry, revocation, password, the link's own items), count as "seen" and never as "downloaded".
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, jobs as jobsTable, shareLinks, users, versionPreviews } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { shareViewKind } from "../../src/modules/documents/share-public.js";
import { shareViewerKind } from "@sitekeep/shared";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;

async function pdfBytes(text = "Plan"): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText(text, { x: 20, y: 100, size: 12 });
  return doc.save();
}
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-sharepv-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@spv.test", name: "admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
const tokenOf = (url: string) => url.split("#")[1]!;

describe("viewing a shared file in the browser", () => {
  let admin: string;
  let pid: string;
  let folderId: string;
  let pdfId: string;
  let pngId: string;
  let docxId: string;
  let xlsxId: string;
  let ifcId: string;
  let otherId: string;
  const P = () => `/projects/${pid}`;

  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie: admin }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? safe(res.body) : null };
  };
  const preview = async (ip: string, token: string, itemId: string, password?: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/public/shares/preview", remoteAddress: ip, payload: { token, itemId, password } });
    return { status: res.statusCode, body: safe(res.body) };
  };
  const share = async (versionIds: string[], extra: Record<string, unknown> = {}) => {
    const res = await call("POST", `${P()}/shares`, { versionIds, title: "Önizleme", ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { id: res.body.links[0].id as string, token: tokenOf(res.body.links[0].url) };
  };

  async function upload(name: string, data: Uint8Array | string, folder = folderId): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([data]), name);
    const req = new Request("http://x", { method: "POST", body: form });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1${P()}/folders/${folder}/files`,
      headers: { cookie: admin, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    const fileId = res.json().results[0].fileId as string;
    return (await call("GET", `${P()}/files/${fileId}`)).body.latest.id;
  }

  it("sets up a project with a PDF, an image, office files, a model and an unshared file", async () => {
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@spv.test", password: PW } });
    admin = `cde_session=${login.cookies.find((c) => c.name === "cde_session")!.value}`;
    const p = await call("POST", "/projects", { code: "SPV", name: "Önizleme" });
    pid = p.body.id;
    folderId = (await call("GET", `${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    pdfId = await upload("pafta.pdf", await pdfBytes());
    pngId = await upload("foto.png", PNG);
    docxId = await upload("rapor.docx", "not really a docx");
    xlsxId = await upload("metraj.xlsx", "not really a workbook");
    ifcId = await upload("model.ifc", "ISO-10303-21;");
    otherId = await upload("gizli.pdf", await pdfBytes("Gizli"));
  });

  it("knows which files can be shown", () => {
    expect(shareViewKind("a.pdf")).toBe("pdf");
    expect(shareViewKind("a.PNG")).toBe("image");
    expect(shareViewKind("a.docx")).toBe("office");
    expect(shareViewKind("a.xlsx")).toBe("office");
    expect(shareViewKind("a.pptx")).toBe("office");
    expect(shareViewKind("a.csv")).toBeNull();
    expect(shareViewKind("a.ifc")).toBeNull();
    expect(shareViewKind("a.dwg")).toBeNull();
    expect(shareViewKind("a.zip")).toBeNull();
    // View on the share page also opens models (3D) and drawings (2D) from their viewer data.
    expect(shareViewerKind("a.pdf")).toBe("pdf");
    expect(shareViewerKind("a.ifc")).toBe("model");
    expect(shareViewerKind("a.DWG")).toBe("drawing");
    expect(shareViewerKind("a.dxf")).toBe("drawing");
    expect(shareViewerKind("a.zip")).toBeNull();
  });

  it("shows a PDF inline through a single-use view ticket: seen, not downloaded, audited as viewed", async () => {
    const { id, token } = await share([pdfId, pngId]);
    const r = await preview("10.9.0.1", token, pdfId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "ready", kind: "pdf" });
    expect(r.body.url).toMatch(/^\/api\/v1\/public\/shares\/view\//);
    const before = (await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id)))[0]!;
    expect(before.firstSeenAt).toBeNull();
    const file = await app.inject({ method: "GET", url: r.body.url, remoteAddress: "10.9.0.1" });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(file.headers["content-disposition"]).toMatch(/^inline;/);
    expect(file.headers["cache-control"]).toBe("no-store");
    expect(file.headers["content-security-policy"]).toContain("sandbox");
    expect(file.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    // Single use.
    expect((await app.inject({ method: "GET", url: r.body.url, remoteAddress: "10.9.0.1" })).statusCode).toBe(404);
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id));
    expect(row!.downloadCount).toBe(0);
    expect(row!.lastDownloadAt).toBeNull();
    expect(row!.firstSeenAt).not.toBeNull();
    expect(row!.lastSeenAt).not.toBeNull();
    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.viewed"));
    expect(audits.some((a) => (a.details as { shareId?: string }).shareId === id)).toBe(true);
    expect((await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.downloaded"))).length).toBe(0);

    // An image is shown as itself.
    const img = await preview("10.9.0.1", token, pngId);
    expect(img.body).toMatchObject({ status: "ready", kind: "image" });
    const imgRes = await app.inject({ method: "GET", url: img.body.url, remoteAddress: "10.9.0.1" });
    expect(imgRes.statusCode).toBe(200);
    expect(imgRes.headers["content-type"]).toBe("image/png");
  });

  it("does not mix view and download tickets", async () => {
    const { token } = await share([pdfId]);
    const view = await preview("10.9.1.1", token, pdfId);
    const asDownload = view.body.url.replace("/view/", "/file/");
    expect((await app.inject({ method: "GET", url: asDownload, remoteAddress: "10.9.1.1" })).statusCode).toBe(404);
    const dl = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.9.1.2", payload: { token, itemId: pdfId } });
    const asView = (dl.json().url as string).replace("/file/", "/view/");
    expect((await app.inject({ method: "GET", url: asView, remoteAddress: "10.9.1.2" })).statusCode).toBe(404);
  });

  it("never shows a file that is not in the link, nor another version of it", async () => {
    const { token } = await share([pdfId]);
    expect((await preview("10.9.2.1", token, otherId)).status).toBe(404);
    expect((await preview("10.9.2.1", token, pngId)).status).toBe(404);
    // A new version of the shared file is not in the link either.
    const v2 = await upload("pafta.pdf", await pdfBytes("V2"));
    expect(v2).not.toBe(pdfId);
    expect((await preview("10.9.2.1", token, v2)).status).toBe(404);
    expect((await preview("10.9.2.1", token, pdfId)).body.status).toBe("ready");
  });

  it("refuses expired and revoked links, also for a view ticket issued before", async () => {
    const expired = await share([pdfId]);
    await handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, expired.id));
    expect((await preview("10.9.3.1", expired.token, pdfId)).status).toBe(404);

    const revoked = await share([pdfId]);
    const r = await preview("10.9.3.2", revoked.token, pdfId);
    expect(r.body.status).toBe("ready");
    expect((await call("DELETE", `${P()}/shares/${revoked.id}`)).status).toBe(200);
    expect((await preview("10.9.3.2", revoked.token, pdfId)).status).toBe(404);
    expect((await app.inject({ method: "GET", url: r.body.url, remoteAddress: "10.9.3.2" })).statusCode).toBe(404);

    const unknown = await preview("10.9.3.3", "sitekeep_share_" + "B".repeat(43), pdfId);
    expect(unknown.status).toBe(404);
  });

  it("needs the password of a protected link", async () => {
    const { token } = await share([pdfId], { password: "gizli-parola-9" });
    expect((await preview("10.9.4.1", token, pdfId)).status).toBe(401);
    expect((await preview("10.9.4.1", token, pdfId, "yanlis-parola")).status).toBe(401);
    expect((await preview("10.9.4.1", token, pdfId, "gizli-parola-9")).body.status).toBe("ready");
  });

  it("shows an office file through its PDF: ready, being made, or not available", async () => {
    const { token } = await share([docxId, xlsxId, ifcId]);
    // No converter in the tests and no PDF yet: nothing queued, the page offers the download.
    expect((await preview("10.9.5.1", token, docxId)).body).toEqual({ status: "none", kind: "pdf" });
    const queued = await handle.db.select().from(jobsTable);
    expect(queued.some((j) => (j.payload as { versionId?: string; kind?: string }).versionId === docxId && (j.payload as { kind?: string }).kind === "pdf")).toBe(false);
    // Being made.
    await handle.db.insert(versionPreviews).values({ versionId: xlsxId, kind: "pdf", status: "processing" });
    expect((await preview("10.9.5.1", token, xlsxId)).body).toEqual({ status: "pending", kind: "pdf" });
    // Failed: not tried again from the public page.
    await handle.db.update(versionPreviews).set({ status: "failed", error: "x" }).where(and(eq(versionPreviews.versionId, xlsxId), eq(versionPreviews.kind, "pdf")));
    expect((await preview("10.9.5.1", token, xlsxId)).body).toEqual({ status: "none", kind: "pdf" });
    // Ready: the PDF rendition is served, never the original.
    const stored = await storage.putBytes(await pdfBytes("Rapor"), `projects/${pid}/previews`);
    await handle.db.insert(versionPreviews).values({ versionId: docxId, kind: "pdf", status: "ready", storageKey: stored.key });
    const r = await preview("10.9.5.1", token, docxId);
    expect(r.body).toMatchObject({ status: "ready", kind: "pdf" });
    const file = await app.inject({ method: "GET", url: r.body.url, remoteAddress: "10.9.5.1" });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(file.headers["content-disposition"]).toContain("rapor.pdf");
    expect(file.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    // A model is shown in 3D once converted (share-view-3d.test.ts); this one is still queued.
    expect((await preview("10.9.5.1", token, ifcId)).body).toEqual({ status: "pending", kind: "model" });
  });

  it("queues the office PDF once when a converter is configured, however often the recipient asks", async () => {
    // A second app on the same database whose office converter is "configured" (never actually called here:
    // the job queue is not started).
    const withConverter = await buildApp({
      db: handle.db,
      storage,
      jobs: new JobQueue(handle.db, storage),
      office: { canConvert: async () => true, officeToPdf: async () => undefined } as never,
    });
    try {
      const pptx = await upload("sunum.pptx", "not really slides");
      const { token } = await share([pptx]);
      const ask = async () =>
        safe((await withConverter.inject({ method: "POST", url: "/api/v1/public/shares/preview", remoteAddress: "10.9.7.1", payload: { token, itemId: pptx } })).body);
      for (let i = 0; i < 5; i++) expect(await ask()).toEqual({ status: "pending", kind: "pdf" });
      const queued = (await handle.db.select().from(jobsTable)).filter((j) => {
        const p = j.payload as { versionId?: string; kind?: string };
        return p.versionId === pptx && p.kind === "pdf";
      });
      expect(queued).toHaveLength(1);
      // The converter could not be reached just now: not asked again at once.
      await handle.db.update(versionPreviews).set({ status: "unavailable", updatedAt: new Date() }).where(and(eq(versionPreviews.versionId, pptx), eq(versionPreviews.kind, "pdf")));
      expect(await ask()).toEqual({ status: "none", kind: "pdf" });
      // Ten minutes later it is.
      await handle.db.update(versionPreviews).set({ updatedAt: new Date(Date.now() - 11 * 60_000) }).where(and(eq(versionPreviews.versionId, pptx), eq(versionPreviews.kind, "pdf")));
      expect(await ask()).toEqual({ status: "pending", kind: "pdf" });
    } finally {
      await withConverter.close();
    }
  });

  it("stamps the PDF of a watermarked class with the recipient, and does not show such an image", async () => {
    const secret = await call("POST", `${P()}/folders`, { parentId: folderId, name: "Hassas", securityClass: "sensitive" });
    expect(secret.status).toBe(200);
    const pdf = await upload("hassas.pdf", await pdfBytes("Hassas"), secret.body.id);
    const png = await upload("hassas.png", PNG, secret.body.id);
    const res = await call("POST", `${P()}/shares`, { versionIds: [pdf, png], title: "Hassas", recipients: [{ name: "Ayşe Dış" }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const token = tokenOf(res.body.links[0].url);
    const r = await preview("10.9.6.1", token, pdf);
    expect(r.body.status).toBe("ready");
    const file = await app.inject({ method: "GET", url: r.body.url, remoteAddress: "10.9.6.1" });
    expect(file.statusCode).toBe(200);
    const original = await pdfBytes("Hassas");
    expect(file.rawPayload.length).toBeGreaterThan(original.length);
    expect((await preview("10.9.6.1", token, png)).body).toEqual({ status: "none", kind: "image" });
  });
});
