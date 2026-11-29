/**
 * WebDAV saving (#307): the second switch, PUT as a new document / new version through the upload rules,
 * naming standard refusal, permissions, temporary files, the Word safe-save rename dance, MKCOL, MOVE, COPY,
 * DELETE, LOCK / UNLOCK on the app's editor locks, PROPPATCH.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, fileVersions, files, folders, projects, users, wopiLocks } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-davw-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), maxUploadBytes: 1024 * 1024 });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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

const basic = (key: string) => ({ authorization: `Basic ${Buffer.from(`me:${key}`).toString("base64")}` });

async function dav(key: string, method: string, url: string, headers: Record<string, string> = {}, payload?: string | Buffer) {
  const res = await app.inject({ method: method as "GET", url: `/api/v1/dav/${enc(url)}`, headers: { ...basic(key), ...headers }, payload });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const dest = (p: string) => ({ destination: `http://localhost/api/v1/dav/${enc(p)}` });

describe("WebDAV saving", () => {
  let adminCookie = "";
  let pid = "";
  let work = "";
  let editorKey = "", editorReadKey = "", viewerKey = "", uploaderKey = "", otherKey = "";
  const ids: Record<string, string> = {};
  const admin = (m: string, u: string, p?: unknown) =>
    app.inject({ method: m as "GET", url: `/api/v1${u}`, headers: { cookie: adminCookie }, payload: p as object }).then((r) => ({ status: r.statusCode, body: r.body ? r.json() : null }));
  const current = async (name: string) => {
    const [row] = await handle.db.select().from(files).where(and(eq(files.name, name), isNull(files.deletedAt)));
    if (!row) return null;
    const versions = await handle.db.select().from(fileVersions).where(eq(fileVersions.fileId, row.id));
    return { file: row, versions: versions.length };
  };
  let wipName = "";
  const B = () => `WDV/${wipName}`;
  const W = (p: string) => `${B()}/Çalışma/${p}`;

  it("sets up a project, people with edit / view / upload-only rights and a folder with a naming standard", async () => {
    adminCookie = await login("admin@7d.test");
    for (const k of ["editor", "viewer", "uploader", "other"]) ids[k] = (await admin("POST", "/users", { email: `${k}@davw.test`, name: k, password: PW })).body.id;
    const p = (await admin("POST", "/projects", { code: "WDV", name: "Dav yazma" })).body;
    pid = p.id;
    for (const k of ["editor", "viewer", "uploader", "other"]) await admin("POST", `/projects/${pid}/members`, { email: `${k}@davw.test` });
    const wip = (await admin("GET", `/projects/${pid}/folders/${p.rootFolderId}/contents`)).body.folders[0];
    wipName = wip.name;
    work = (await admin("POST", `/projects/${pid}/folders`, { parentId: wip.id, name: "Çalışma" })).body.id;
    const named = (await admin("POST", `/projects/${pid}/folders`, { parentId: wip.id, name: "Standart" })).body.id;
    const std = await admin("POST", `/projects/${pid}/naming-standards`, {
      name: "Basit",
      delimiter: "-",
      fields: [
        { name: "Tip", type: "list", values: [{ code: "PL" }, { code: "RP" }] },
        { name: "No", type: "number", digits: 3 },
      ],
    });
    expect(std.status, JSON.stringify(std.body)).toBe(200);
    expect((await admin("PATCH", `/projects/${pid}/folders/${named}`, { namingStandardId: std.body.id })).status).toBe(200);
    for (const f of [work, named]) {
      const grant = await admin("PUT", `/projects/${pid}/folders/${f}/permissions`, {
        entries: [
          { subjectType: "user", subjectId: ids.editor, level: "edit" },
          { subjectType: "user", subjectId: ids.other, level: "edit" },
          { subjectType: "user", subjectId: ids.viewer, level: "view_download" },
          { subjectType: "user", subjectId: ids.uploader, level: "upload_only" },
        ],
      });
      expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    }
    expect((await admin("PUT", "/admin/settings/mcp", { tokenCreators: "everyone", allowWriteTokens: true })).status).toBe(200);
    const key = async (who: string, scope: string) =>
      (await app.inject({ method: "POST", url: "/api/v1/auth/tokens", headers: { cookie: await login(`${who}@davw.test`) }, payload: { name: "Masaüstü", scope } })).json().token as string;
    editorKey = await key("editor", "write");
    editorReadKey = await key("editor", "read");
    viewerKey = await key("viewer", "write");
    uploaderKey = await key("uploader", "write");
    otherKey = await key("other", "write");
  });

  it("keeps saving off until the second switch is on (read-only view, DAV class 1)", async () => {
    expect((await admin("PUT", "/admin/privacy/connections/webdav", { enabled: true })).status).toBe(200);
    const opt = await dav(editorKey, "OPTIONS", "");
    expect(opt.headers.dav).toBe("1");
    expect((await dav(editorKey, "PUT", W("Not.txt"), {}, "x")).status).toBe(405);
    const rows = (await admin("PUT", "/admin/privacy/connections/webdav_write", { enabled: true })).body as { id: string; enabled: boolean }[];
    expect(rows.find((r) => r.id === "webdav_write")).toMatchObject({ enabled: true });
    expect(rows.find((r) => r.id === "webdav")).toMatchObject({ enabled: true });
    const on = await dav(editorKey, "OPTIONS", "");
    expect(on.headers.dav).toBe("1, 2");
    expect(String(on.headers.allow)).toContain("PUT");
    const listed = await dav(editorKey, "PROPFIND", `${B()}/`, { depth: "1" });
    expect(listed.body).toContain("<D:supportedlock>");
  });

  it("PUT of a new name creates a document through the upload path (audited, via webdav)", async () => {
    const r = await dav(editorKey, "PUT", W("Rapor.txt"), { "content-type": "text/plain" }, "birinci");
    expect(r.status, r.body).toBe(201);
    expect(r.headers.etag).toBeTruthy();
    expect(await current("Rapor.txt")).toMatchObject({ versions: 1 });
    const got = await dav(editorKey, "GET", W("Rapor.txt"));
    expect(got.body).toBe("birinci");
    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "file.uploaded"));
    expect(audits.some((a) => (a.details as { via?: string; name?: string }).via === "webdav" && (a.details as { name?: string }).name === "Rapor.txt")).toBe(true);
  });

  it("PUT over an existing document adds a new version and keeps the old one; the same content adds nothing", async () => {
    const r = await dav(editorKey, "PUT", W("Rapor.txt"), {}, "ikinci");
    expect(r.status, r.body).toBe(204);
    const c = await current("Rapor.txt");
    expect(c).toMatchObject({ versions: 2, file: { currentVersion: 2 } });
    expect((await dav(editorKey, "GET", W("Rapor.txt"))).body).toBe("ikinci");
    expect((await dav(editorKey, "PUT", W("Rapor.txt"), {}, "ikinci")).status).toBe(204);
    expect((await current("Rapor.txt"))!.versions).toBe(2);
    // No content-type at all (some clients) streams the same way.
    const bare = await app.inject({ method: "PUT", url: `/api/v1/dav/${enc(W("Rapor.txt"))}`, headers: { ...basic(editorKey) }, payload: Buffer.from("üçüncü") });
    expect(bare.statusCode, bare.body).toBe(204);
    expect((await current("Rapor.txt"))!.versions).toBe(3);
    const versions = await handle.db.select().from(auditLog).where(eq(auditLog.action, "file.version_added"));
    expect(versions.filter((a) => (a.details as { via?: string }).via === "webdav").length).toBe(2);
  });

  it("refuses names the folder's naming standard rejects (403 with the reason) and accepts good ones", async () => {
    const bad = await dav(editorKey, "PUT", `${B()}/Standart/serbest ad.pdf`, {}, "%PDF");
    expect(bad.status).toBe(403);
    expect(bad.body).toMatch(/standard|standart/i);
    expect(await current("serbest ad.pdf")).toBeNull();
    const good = await dav(editorKey, "PUT", `${B()}/Standart/PL-001.pdf`, {}, "%PDF-1.4");
    expect(good.status, good.body).toBe(201);
    // A rename into a name the standard refuses is refused too.
    const mv = await dav(editorKey, "MOVE", `${B()}/Standart/PL-001.pdf`, dest(`${B()}/Standart/yanlış.pdf`));
    expect(mv.status).toBe(403);
    expect(await current("PL-001.pdf")).not.toBeNull();
  });

  it("applies the folder permissions: view-only cannot save, upload-only can add but not overwrite others' files, read keys cannot write", async () => {
    expect((await dav(viewerKey, "PUT", W("Görüntüleyen.txt"), {}, "x")).status).toBe(403);
    expect((await dav(viewerKey, "PUT", W("Rapor.txt"), {}, "x")).status).toBe(403);
    expect((await dav(editorReadKey, "PUT", W("Okuma.txt"), {}, "x")).status).toBe(403);
    const up = await dav(uploaderKey, "PUT", W("Yükleyen.txt"), {}, "benim");
    expect(up.status, up.body).toBe(201);
    expect((await dav(uploaderKey, "PUT", W("Rapor.txt"), {}, "başkasının")).status).toBe(403);
    expect((await current("Rapor.txt"))!.versions).toBe(3);
    // Upload-only users see their own file only.
    const list = await dav(uploaderKey, "PROPFIND", W(""), { depth: "1" });
    expect(list.body).toContain("Y%C3%BCkleyen.txt");
    expect(list.body).not.toContain("Rapor.txt");
    expect((await dav(viewerKey, "MKCOL", W("Yeni"))).status).toBe(403);
    expect((await dav(viewerKey, "DELETE", W("Rapor.txt"))).status).toBe(403);
  });

  it("keeps temporary and system files out of the documents, per user", async () => {
    for (const name of ["~$Rapor.docx", ".DS_Store", "._Rapor.txt", "Thumbs.db", "desktop.ini", "~WRL0001.tmp"]) {
      const r = await dav(editorKey, "PUT", W(name), {}, "çöp");
      expect(r.status, `${name} ${r.body}`).toBe(201);
      expect(await current(name), name).toBeNull();
    }
    const mine = await dav(editorKey, "PROPFIND", W(""), { depth: "1" });
    expect(mine.body).toContain("~%24Rapor.docx");
    expect((await dav(editorKey, "GET", W("~$Rapor.docx"))).body).toBe("çöp");
    const theirs = await dav(otherKey, "PROPFIND", W(""), { depth: "1" });
    expect(theirs.body).not.toContain("~%24Rapor.docx");
    expect((await dav(editorKey, "DELETE", W("~$Rapor.docx"))).status).toBe(204);
    expect((await dav(editorKey, "GET", W("~$Rapor.docx"))).status).toBe(404);
    // Viewers cannot write even temporary files.
    expect((await dav(viewerKey, "PUT", W(".DS_Store"), {}, "x")).status).toBe(403);
  });

  it("an empty PUT (Explorer / Finder create the file first) makes no document; the content then makes version 1", async () => {
    expect((await dav(editorKey, "PUT", W("Yeni.txt"), {}, "")).status).toBe(201);
    expect(await current("Yeni.txt")).toBeNull();
    const shown = await dav(editorKey, "PROPFIND", W("Yeni.txt"), { depth: "0" });
    expect(shown.status).toBe(207);
    expect(shown.body).toContain("<D:getcontentlength>0</D:getcontentlength>");
    expect((await dav(editorKey, "PROPPATCH", W("Yeni.txt"), { "content-type": "text/xml" }, '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:schemas-microsoft-com:"><D:set><D:prop><Z:Win32LastModifiedTime>Sun, 29 Nov 2026 10:00:00 GMT</Z:Win32LastModifiedTime><Z:Win32FileAttributes>00000020</Z:Win32FileAttributes></D:prop></D:set></D:propertyupdate>')).body).toContain("Win32FileAttributes");
    expect((await dav(editorKey, "PUT", W("Yeni.txt"), {}, "içerik")).status).toBe(201);
    expect(await current("Yeni.txt")).toMatchObject({ versions: 1 });
    // An empty PUT over a document is ignored (no empty version).
    expect((await dav(editorKey, "PUT", W("Yeni.txt"), {}, "")).status).toBe(204);
    expect((await current("Yeni.txt"))!.versions).toBe(1);
  });

  it("Word's safe save (rename away, temp file into the name, delete the backup) makes a new version of the same document", async () => {
    const before = (await current("Rapor.txt"))!;
    // Word: write ~WRL0002.tmp, lock the document, rename it to ~WRL0005.tmp, rename the temp into its name, delete the backup.
    const lock = await dav(editorKey, "LOCK", W("Rapor.txt"), { "content-type": "text/xml", timeout: "Second-180" }, '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner><D:href>EDITOR</D:href></D:owner></D:lockinfo>');
    expect(lock.status, lock.body).toBe(200);
    const token = String(lock.headers["lock-token"]).replace(/[<>]/g, "");
    expect(token).toMatch(/^opaquelocktoken:/);
    expect((await dav(editorKey, "PUT", W("~WRL0002.tmp"), {}, "kaydedilen")).status).toBe(201);
    expect((await dav(editorKey, "MOVE", W("Rapor.txt"), { ...dest(W("~WRL0005.tmp")), if: `(<${token}>)` })).status).toBe(201);
    // Hidden from the editor for now, still there for everyone else.
    expect((await dav(editorKey, "PROPFIND", W("Rapor.txt"), { depth: "0" })).status).toBe(404);
    expect((await dav(otherKey, "PROPFIND", W("Rapor.txt"), { depth: "0" })).status).toBe(207);
    expect((await dav(editorKey, "GET", W("~WRL0005.tmp"))).body).toBe("üçüncü");
    const mv = await dav(editorKey, "MOVE", W("~WRL0002.tmp"), { ...dest(W("Rapor.txt")), overwrite: "F" });
    expect(mv.status, mv.body).toBe(204);
    expect((await dav(editorKey, "DELETE", W("~WRL0005.tmp"))).status).toBe(204);
    const after = (await current("Rapor.txt"))!;
    expect(after.file.id).toBe(before.file.id);
    expect(after.versions).toBe(before.versions + 1);
    expect((await dav(editorKey, "GET", W("Rapor.txt"))).body).toBe("kaydedilen");
    expect((await dav(editorKey, "UNLOCK", W("Rapor.txt"), { "lock-token": `<${token}>` })).status).toBe(204);
  });

  it("LOCK uses the app's editor lock: others get 423 until UNLOCK; refresh extends it", async () => {
    const lock = await dav(editorKey, "LOCK", W("Yeni.txt"), { "content-type": "text/xml" }, '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>');
    expect(lock.status).toBe(200);
    expect(lock.body).toContain("<D:lockdiscovery>");
    const token = String(lock.headers["lock-token"]).replace(/[<>]/g, "");
    const [row] = await handle.db.select().from(wopiLocks);
    expect(row).toMatchObject({ editor: "webdav", userId: ids.editor, lockId: token });
    expect((await dav(otherKey, "PUT", W("Yeni.txt"), {}, "başkası")).status).toBe(423);
    expect((await dav(otherKey, "LOCK", W("Yeni.txt"), { "content-type": "text/xml" }, "<D:lockinfo xmlns:D=\"DAV:\"/>")).status).toBe(423);
    expect((await dav(otherKey, "DELETE", W("Yeni.txt"))).status).toBe(423);
    // The lock owner saves without trouble.
    expect((await dav(editorKey, "PUT", W("Yeni.txt"), { if: `(<${token}>)` }, "kilitli kayıt")).status).toBe(204);
    const refresh = await dav(editorKey, "LOCK", W("Yeni.txt"), { if: `(<${token}>)`, timeout: "Second-600" });
    expect(refresh.status).toBe(200);
    expect(refresh.body).toContain("Second-600");
    expect((await dav(editorKey, "UNLOCK", W("Yeni.txt"), { "lock-token": `<${token}>` })).status).toBe(204);
    expect(await handle.db.select().from(wopiLocks)).toHaveLength(0);
    expect((await dav(otherKey, "PUT", W("Yeni.txt"), {}, "şimdi olur")).status).toBe(204);
    // A view-only user cannot lock (Office then opens read-only).
    expect((await dav(viewerKey, "LOCK", W("Yeni.txt"), { "content-type": "text/xml" }, "<D:lockinfo xmlns:D=\"DAV:\"/>")).status).toBe(403);
  });

  it("MKCOL creates a folder with the folder rights of the app; Explorer's 'New folder' rename works", async () => {
    // Folder creation needs "manage" in the app: the editor cannot, the admin's key can.
    expect((await dav(editorKey, "MKCOL", W("Yeni klasör"))).status).toBe(403);
    const adminKey = (await app.inject({ method: "POST", url: "/api/v1/auth/tokens", headers: { cookie: adminCookie }, payload: { name: "Masaüstü", scope: "write" } })).json().token as string;
    expect((await dav(adminKey, "MKCOL", W("Yeni klasör"))).status).toBe(201);
    expect((await dav(adminKey, "MKCOL", W("Yeni klasör"))).status).toBe(405);
    expect((await dav(adminKey, "MKCOL", W("Yok/Alt"))).status).toBe(409);
    expect((await dav(adminKey, "MOVE", W("Yeni klasör"), dest(W("Teslim")))).status).toBe(201);
    const names = (await handle.db.select().from(folders).where(isNull(folders.deletedAt))).map((f) => f.name);
    expect(names).toContain("Teslim");
    expect(names).not.toContain("Yeni klasör");
    expect((await dav(adminKey, "COPY", W("Teslim"), dest(W("Teslim 2")))).status).toBe(403);
    expect((await dav(adminKey, "DELETE", W("Teslim"))).status).toBe(204);
    expect((await dav(adminKey, "MKCOL", "WDV2")).status).toBe(403);
  });

  it("MOVE renames / moves a document, COPY copies it, DELETE trashes it — all with the app's rules", async () => {
    const mv = await dav(editorKey, "MOVE", W("Yükleyen.txt"), dest(W("Taşınan.txt")));
    expect(mv.status, mv.body).toBe(201);
    expect(await current("Taşınan.txt")).not.toBeNull();
    expect((await dav(editorKey, "MOVE", W("Taşınan.txt"), { ...dest(W("Rapor.txt")), overwrite: "F" })).status).toBe(412);
    expect((await dav(editorKey, "MOVE", W("Taşınan.txt"), dest(W("Rapor.txt")))).status).toBe(403);
    expect((await dav(editorKey, "MOVE", W("Taşınan.txt"), { destination: "http://localhost/api/v1/dav/BASKA/x.txt" })).status).toBe(403);
    const cp = await dav(editorKey, "COPY", W("Taşınan.txt"), dest(W("Kopya.txt")));
    expect(cp.status, cp.body).toBe(201);
    expect((await dav(editorKey, "GET", W("Kopya.txt"))).body).toBe("benim");
    // Viewers may not delete; editors move it to the trash (soft delete, audited).
    expect((await dav(viewerKey, "DELETE", W("Kopya.txt"))).status).toBe(403);
    expect((await dav(editorKey, "DELETE", W("Kopya.txt"))).status).toBe(204);
    const [trashed] = await handle.db.select().from(files).where(eq(files.name, "Kopya.txt"));
    expect(trashed!.deletedAt).not.toBeNull();
    const del = await handle.db.select().from(auditLog).where(eq(auditLog.action, "file.deleted"));
    expect(del.some((a) => (a.details as { via?: string }).via === "webdav")).toBe(true);
  });

  it("refuses files over the upload limit (413) without creating anything", async () => {
    const big = Buffer.alloc(1024 * 1024 + 10, 65);
    expect((await dav(editorKey, "PUT", W("Büyük.bin"), {}, big)).status).toBe(413);
    expect(await current("Büyük.bin")).toBeNull();
  });

  it("a closed project refuses saving", async () => {
    await handle.db.update(projects).set({ closedAt: new Date() }).where(eq(projects.id, pid));
    expect((await dav(editorKey, "PUT", W("Kapalı.txt"), {}, "x")).status).toBe(403);
  });
});
