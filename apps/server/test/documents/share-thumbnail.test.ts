/**
 * Small pictures on the page behind an external link (docs/features/DOCUMENT_SHARING.md#thumbnails):
 * POST /public/shares/thumbnail answers the server's picture of one item of the link (a PDF's first page, an
 * image scaled down, a model, a drawing), 202 while it is being made (queued lazily), 404 when there is none.
 * Same checks as the other public routes (token, expiry, revocation, password, the link's own items, the
 * security class); never the file itself; not seen, not downloaded, not audited; rate limited per address.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, like } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { shareThumbnailKind } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, fileVersions, jobs as jobsTable, shareLinks, users, versionPreviews } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { FILE_THUMB_JOB } from "../../src/previews/file-thumbnails.js";
import { SHARE_THUMB_REQUESTS } from "../../src/modules/documents/share-public.js";
import { IMAGE_MAX_PIXELS, THUMB_HEIGHT, THUMB_WIDTH, imageSize, imageThumbnail } from "../../src/previews/thumb-worker.js";

const PW = "Sifre-1234567";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;
let jobs: JobQueue;

async function pdfBytes(text = "Plan"): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 560]).drawText(text, { x: 20, y: 500, size: 24 });
  return doc.save();
}
/** A 64 × 40 PNG, red. */
function pngBytes(): Buffer {
  const c = createCanvas(64, 40);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(0, 0, 64, 40);
  return c.toBuffer("image/png");
}
const isWebp = (b: Uint8Array) => Buffer.from(b.subarray(0, 4)).toString("latin1") === "RIFF" && Buffer.from(b.subarray(8, 12)).toString("latin1") === "WEBP";
const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
const tokenOf = (url: string) => url.split("#")[1]!;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-sharethumb-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values({ email: "admin@sth.test", name: "admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("what gets a picture", () => {
  it("knows the kinds the share page shows small", () => {
    expect(shareThumbnailKind("Pafta.PDF")).toBe("page");
    expect(shareThumbnailKind("Rapor.docx")).toBe("page");
    expect(shareThumbnailKind("Foto.jpg")).toBe("image");
    expect(shareThumbnailKind("Logo.svg")).toBeNull();
    expect(shareThumbnailKind("Bina.ifc")).toBe("model");
    expect(shareThumbnailKind("Kat.dwg")).toBe("drawing");
    expect(shareThumbnailKind("arsiv.zip")).toBeNull();
  });

  it("reads an image's size from its header and refuses a huge one before decoding it", async () => {
    expect(imageSize(pngBytes())).toEqual({ width: 64, height: 40 });
    const c = createCanvas(30, 20);
    expect(imageSize(c.toBuffer("image/jpeg"))).toEqual({ width: 30, height: 20 });
    expect(imageSize(c.toBuffer("image/webp"))).toEqual({ width: 30, height: 20 });
    expect(imageSize(Buffer.from("not an image at all, really"))).toBeNull();
    // A PNG header claiming 10 000 × 10 000 pixels.
    const huge = Buffer.from(pngBytes());
    huge.writeUInt32BE(10_000, 16);
    huge.writeUInt32BE(10_000, 20);
    expect(10_000 * 10_000).toBeGreaterThan(IMAGE_MAX_PIXELS);
    const file = path.join(dataDir, "huge.png");
    writeFileSync(file, huge);
    await expect(imageThumbnail({ imagePath: file })).rejects.toThrow(/larger than/);
  });
});

describe("POST /public/shares/thumbnail", () => {
  let admin: string;
  let pid: string;
  let folderId: string;
  let pdfId: string;
  let pngId: string;
  let zipId: string;
  let docxId: string;
  const P = () => `/projects/${pid}`;

  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie: admin }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? safe(res.body) : null };
  };
  const thumb = (ip: string, token: string, itemId: string, password?: string) =>
    app.inject({ method: "POST", url: "/api/v1/public/shares/thumbnail", remoteAddress: ip, payload: { token, itemId, password } });
  const share = async (versionIds: string[], extra: Record<string, unknown> = {}) => {
    const res = await call("POST", `${P()}/shares`, { versionIds, title: "Küçük", ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { id: res.body.links[0].id as string, token: tokenOf(res.body.links[0].url) };
  };
  const shareAudits = async (shareId: string) =>
    (await handle.db.select().from(auditLog).where(like(auditLog.action, "share.%"))).filter(
      (a) => a.action !== "share.created" && ((a.details as { shareId?: string }).shareId === shareId || a.targetId === shareId),
    );
  const thumbJobs = async (vid: string) =>
    (await handle.db.select().from(jobsTable).where(and(eq(jobsTable.kind, FILE_THUMB_JOB), eq(jobsTable.status, "queued")))).filter((j) => j.payload.versionId === vid);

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

  beforeAll(async () => {
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@sth.test", password: PW } });
    admin = `cde_session=${login.cookies.find((c) => c.name === "cde_session")!.value}`;
    const p = await call("POST", "/projects", { code: "STH", name: "Küçük resim" });
    pid = p.body.id;
    folderId = (await call("GET", `${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    pdfId = await upload("Pafta.pdf", await pdfBytes());
    pngId = await upload("Foto.png", pngBytes());
    zipId = await upload("arsiv.zip", "PK not really");
    docxId = await upload("Rapor.docx", "not really a docx");
    await jobs.drain();
  });

  it("draws a PDF's first page and an image lazily, then serves the picture, never the file", async () => {
    const { id, token } = await share([pdfId, pngId]);
    for (const vid of [pdfId, pngId]) {
      const first = await thumb("10.9.1.1", token, vid);
      expect(first.statusCode, first.body).toBe(202);
      expect(first.json()).toEqual({ status: "pending" });
      // Asked again before it is made: no second job.
      expect((await thumb("10.9.1.1", token, vid)).statusCode).toBe(202);
      expect(await thumbJobs(vid)).toHaveLength(1);
    }
    await jobs.drain();
    for (const vid of [pdfId, pngId]) {
      const res = await thumb("10.9.1.1", token, vid);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("image/webp");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(isWebp(res.rawPayload)).toBe(true);
      expect(res.rawPayload.toString("latin1")).not.toContain("%PDF");
      const img = await loadImage(res.rawPayload);
      expect([img.width, img.height]).toEqual([THUMB_WIDTH, THUMB_HEIGHT]);
    }
    const [row] = await handle.db.select().from(versionPreviews).where(and(eq(versionPreviews.versionId, pdfId), eq(versionPreviews.kind, "thumb")));
    expect(row!.meta.fileThumb?.source).toBe("page");

    // Not opened, not seen, not downloaded, nothing audited.
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id));
    expect(link!.seenCount).toBe(0);
    expect(link!.firstSeenAt).toBeNull();
    expect(link!.lastSeenAt).toBeNull();
    expect(link!.downloadCount).toBe(0);
    expect(link!.lastDownloadAt).toBeNull();
    expect(await shareAudits(id)).toEqual([]);
  });

  it("answers 404 for a type it draws nothing of, and for an office file without its PDF when no converter is set", async () => {
    const { token } = await share([zipId, docxId]);
    expect((await thumb("10.9.2.1", token, zipId)).statusCode).toBe(404);
    expect((await thumb("10.9.2.1", token, docxId)).statusCode).toBe(404);
    // Its PDF on the way: being made; once ready, the picture is drawn from the PDF.
    await handle.db.insert(versionPreviews).values({ versionId: docxId, kind: "pdf", status: "processing" });
    expect((await thumb("10.9.2.1", token, docxId)).statusCode).toBe(202);
    const pdf = await storage.putBytes(await pdfBytes("Rapor"), `projects/${pid}/previews`);
    await handle.db.update(versionPreviews).set({ status: "ready", storageKey: pdf.key }).where(and(eq(versionPreviews.versionId, docxId), eq(versionPreviews.kind, "pdf")));
    expect((await thumb("10.9.2.1", token, docxId)).statusCode).toBe(202);
    await jobs.drain();
    const res = await thumb("10.9.2.1", token, docxId);
    expect(res.statusCode).toBe(200);
    expect(isWebp(res.rawPayload)).toBe(true);
  });

  it("moves a picture waiting in the background tier up", async () => {
    const { token } = await share([pdfId]);
    await handle.db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, pdfId), eq(versionPreviews.kind, "thumb")));
    await handle.db.insert(versionPreviews).values({ versionId: pdfId, kind: "thumb", status: "pending" });
    await jobs.enqueue(FILE_THUMB_JOB, { versionId: pdfId, background: true });
    expect((await thumb("10.9.3.1", token, pdfId)).statusCode).toBe(202);
    const [job] = await thumbJobs(pdfId);
    expect(job!.payload.background).toBeUndefined();
    await jobs.drain();
    expect((await thumb("10.9.3.1", token, pdfId)).statusCode).toBe(200);
  });

  it("refuses an item that is not in the link, and another version of it", async () => {
    const { token } = await share([pdfId]);
    expect((await thumb("10.9.4.1", token, pngId)).statusCode).toBe(404);
    expect((await thumb("10.9.4.1", token, "00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
    const v2 = await upload("Pafta.pdf", await pdfBytes("V2"));
    expect(v2).not.toBe(pdfId);
    expect((await thumb("10.9.4.1", token, v2)).statusCode).toBe(404);
  });

  it("refuses wrong, expired and revoked links", async () => {
    const { token } = await share([pdfId]);
    expect((await thumb("10.9.5.1", `${token.slice(0, -4)}AAAA`, pdfId)).statusCode).toBe(404);
    expect((await thumb("10.9.5.1", "sitekeep_nope_0123456789", pdfId)).statusCode).toBe(404);

    const expired = await share([pdfId]);
    expect((await thumb("10.9.5.2", expired.token, pdfId)).statusCode).toBe(200);
    await handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, expired.id));
    expect((await thumb("10.9.5.2", expired.token, pdfId)).statusCode).toBe(404);

    const revoked = await share([pdfId]);
    expect((await call("DELETE", `${P()}/shares/${revoked.id}`)).status).toBe(200);
    expect((await thumb("10.9.5.3", revoked.token, pdfId)).statusCode).toBe(404);
  });

  it("needs the password of a protected link", async () => {
    const { token } = await share([pdfId], { password: "gizli-parola-9" });
    expect((await thumb("10.9.6.1", token, pdfId)).statusCode).toBe(401);
    expect((await thumb("10.9.6.1", token, pdfId, "yanlis-parola")).statusCode).toBe(401);
    expect((await thumb("10.9.6.1", token, pdfId, "gizli-parola-9")).statusCode).toBe(200);
  });

  it("gives no picture of a watermarked class (not even of a PDF, which View stamps), and does not audit it", async () => {
    const secret = await call("POST", `${P()}/folders`, { parentId: folderId, name: "Hassas", securityClass: "sensitive" });
    expect(secret.status).toBe(200);
    const pdf = await upload("hassas.pdf", await pdfBytes("Gizli"), secret.body.id);
    const png = await upload("hassas.png", pngBytes(), secret.body.id);
    const res = await call("POST", `${P()}/shares`, { versionIds: [pdf, png], title: "Hassas", recipients: [{ name: "Ayşe Dış" }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const token = tokenOf(res.body.links[0].url);
    const before = (await handle.db.select().from(jobsTable)).length;
    expect((await thumb("10.9.7.1", token, pdf)).statusCode).toBe(404);
    expect((await thumb("10.9.7.1", token, png)).statusCode).toBe(404);
    // Nothing queued for them, nothing audited.
    expect((await handle.db.select().from(jobsTable)).length).toBe(before);
    expect(await shareAudits(res.body.links[0].id)).toEqual([]);
  });

  it("a class that limits sharing for the link's maker: refused without an audit row", async () => {
    const outsider = (await handle.db.insert(users).values({ email: "out@sth.test", name: "out", passwordHash: await hashPassword(PW) }).returning())[0]!;
    const raised = await upload("kurum.pdf", await pdfBytes("Kurum"));
    const link = await share([raised]);
    await handle.db.update(shareLinks).set({ createdBy: outsider.id }).where(eq(shareLinks.id, link.id));
    const fileId = (await handle.db.select().from(fileVersions).where(eq(fileVersions.id, raised)))[0]!.fileId;
    expect((await call("PATCH", `${P()}/files/${fileId}`, { securityClass: "internal" })).status).toBe(200);
    expect((await thumb("10.9.8.1", link.token, raised)).statusCode).toBe(404);
    expect((await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.refused"))).filter((a) => (a.details as { shareId?: string }).shareId === link.id)).toEqual([]);
  });

  it("is rate limited per address", async () => {
    const { token } = await share([zipId]);
    let last = 0;
    for (let i = 0; i <= SHARE_THUMB_REQUESTS; i++) last = (await thumb("10.9.9.1", token, zipId)).statusCode;
    expect(last).toBe(429);
    // Another address is not affected.
    expect((await thumb("10.9.9.2", token, pdfId)).statusCode).toBe(404);
  });
});
