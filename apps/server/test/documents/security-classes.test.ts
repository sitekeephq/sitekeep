/**
 * #279: security classification of folders and files (ISO 19650-5). The default list (Açık / Kurum
 * İçi / Hassas), inheritance from the folder, raising by editors and lowering only by project
 * administrators, the rules of a class (hidden from others, no download / share / outside
 * connection, watermark, every access logged) and the class in search, reports and OpenCDE.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { DEFAULT_SECURITY_CLASSES, isSecurityDowngrade, securityClassAllows, securityClassListErrors, shownSecurityClassName } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword, hashToken, newToken } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, files, tokens, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { FolderTree, projectAccess } from "../../src/core/security/access.js";
import { canSeeFile } from "../../src/sheets/service.js";
import { checkLinkTarget } from "../../src/works/links.js";
import { archiveCurrentPublications } from "../../src/cde/archive.js";
import { randomUUID } from "node:crypto";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-seccls-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  for (const [email, isAdmin] of [
    ["admin@sc.test", true],
    ["editor@sc.test", false],
    ["cleared@sc.test", false],
    ["viewer@sc.test", false],
  ] as const)
    await handle.db.insert(users).values({ email, name: email.split("@")[0]!, passwordHash: await hashPassword(PW), isAdmin });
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

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

type Who = { cookie?: string; token?: string };
function client(who: Who) {
  const headers = (): Record<string, string> => (who.token ? { authorization: `Bearer ${who.token}` } : { cookie: who.cookie! });
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: headers(), payload: payload as object });
    return { status: res.statusCode, body: res.body ? safe(res.body) : null, raw: res.rawPayload, headers: res.headers };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    upload: async (url: string, name: string, data: Uint8Array | string) => {
      const form = new FormData();
      form.append("file", new Blob([data as BlobPart]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { ...headers(), "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: safe(res.body) };
    },
  };
}
type Client = ReturnType<typeof client>;

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return doc.save();
}

describe("ISO19650-5 security classification: classes, ranks and inheritance", () => {
  it("has Açık, Kurum İçi and Hassas by default, Hassas with every rule on", () => {
    expect(DEFAULT_SECURITY_CLASSES.map((c) => [c.code, c.name])).toEqual([
      ["open", "Açık"],
      ["internal", "Kurum İçi"],
      ["sensitive", "Hassas"],
    ]);
    const hassas = DEFAULT_SECURITY_CLASSES[2]!;
    expect([hassas.hideFromOthers, hassas.restrictDownload, hassas.restrictShare, hassas.restrictOutbound, hassas.watermark, hassas.logAccess]).toEqual([
      true, true, true, true, true, true,
    ]);
    expect(shownSecurityClassName({ code: "sensitive", name: "Hassas" }, "en")).toBe("Sensitive");
    expect(shownSecurityClassName({ code: "sensitive", name: "Gizli" }, "en")).toBe("Gizli");
  });

  it("orders by rank; an unknown code counts as the most restricted class", () => {
    expect(isSecurityDowngrade(DEFAULT_SECURITY_CLASSES, "sensitive", "open")).toBe(true);
    expect(isSecurityDowngrade(DEFAULT_SECURITY_CLASSES, "open", "internal")).toBe(false);
    expect(isSecurityDowngrade(DEFAULT_SECURITY_CLASSES, "removed", "sensitive")).toBe(false);
    expect(isSecurityDowngrade(DEFAULT_SECURITY_CLASSES, "removed", "internal")).toBe(true);
  });

  it("lets project administrators and the allowed roles through", () => {
    const c = { allowedRoleIds: ["r1"] };
    expect(securityClassAllows(c, { projectAdmin: true })).toBe(true);
    expect(securityClassAllows(c, { roleIds: ["r1"] })).toBe(true);
    expect(securityClassAllows(c, { teamIds: ["r1"] })).toBe(true);
    expect(securityClassAllows(c, { roleIds: ["r2"] })).toBe(false);
  });

  it("checks a list before it is saved", () => {
    expect(securityClassListErrors([])).toEqual(["empty"]);
    const two = [
      { ...DEFAULT_SECURITY_CLASSES[0]!, code: "Bad Code" },
      { ...DEFAULT_SECURITY_CLASSES[1]!, rank: 0 },
    ];
    expect(securityClassListErrors(two)).toEqual(["code:Bad Code", "duplicateRank:0"]);
  });

  it("FolderTree: the nearest folder that sets a class wins; a file's own class wins over its folder", () => {
    const f = (id: string, parentId: string | null, securityClass: string | null) =>
      ({ id, parentId, projectId: "p", name: id, securityClass, deletedAt: null }) as never;
    const tree = new FolderTree([f("root", null, null), f("a", "root", "sensitive"), f("b", "a", null), f("c", "b", "open")], []);
    expect(tree.folderClassCode("root")).toBe("open");
    expect(tree.folderClassCode("b")).toBe("sensitive");
    expect(tree.folderClassCode("c")).toBe("open");
    expect(tree.fileClassCode({ folderId: "c", securityClass: "internal" })).toBe("internal");
    expect(tree.fileClassCode({ folderId: "b", securityClass: null })).toBe("sensitive");
    // Hidden from a member without a role; the folder below that was set back to Açık stays visible.
    const member = { userId: "u" };
    expect(tree.permission({ ...member }, "b").level).toBe("none");
    expect(tree.fileRestricted(member, { folderId: "b", securityClass: null }, "restrictDownload")).toBe(true);
    expect(tree.fileRestricted({ ...member, projectAdmin: true }, { folderId: "b", securityClass: null }, "restrictDownload")).toBe(false);
  });
});

describe("ISO19650-5 security classification: rules on every route", () => {
  let admin: Client;
  let editor: Client;
  let cleared: Client;
  let viewer: Client;
  let pid: string;
  let folderId: string;
  let secretFolderId: string;
  let subFolderId: string;
  let planFileId: string;
  let secretFileId: string;
  let secretVersionId: string;
  let roleId: string;
  let notFileId: string;
  let teklifId: string;
  const P = () => `/projects/${pid}`;
  const userId = async (email: string) => (await handle.db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;
  const audits = async (action: string, targetId: string) =>
    handle.db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)));

  it("sets up a project: an editor, a member with the 'Güvenlik' role and a viewer", async () => {
    admin = client({ cookie: await login("admin@sc.test") });
    editor = client({ cookie: await login("editor@sc.test") });
    cleared = client({ cookie: await login("cleared@sc.test") });
    viewer = client({ cookie: await login("viewer@sc.test") });
    const p = await admin.post("/projects", { code: "SC", name: "Sınıflı" });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    pid = p.body.id;
    folderId = (await admin.get(`${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    for (const email of ["editor@sc.test", "cleared@sc.test", "viewer@sc.test"]) expect((await admin.post(`${P()}/members`, { email })).status).toBe(200);
    const role = await admin.post(`${P()}/roles`, { name: "Güvenlik" });
    expect(role.status, JSON.stringify(role.body)).toBe(200);
    roleId = role.body.id;
    expect((await admin.post(`${P()}/roles/${roleId}/members/${await userId("cleared@sc.test")}`)).status).toBe(200);
    const grants = await admin.put(`${P()}/folders/${folderId}/permissions`, {
      entries: [
        { subjectType: "user", subjectId: await userId("editor@sc.test"), level: "edit" },
        { subjectType: "user", subjectId: await userId("cleared@sc.test"), level: "edit" },
        { subjectType: "user", subjectId: await userId("viewer@sc.test"), level: "view_download" },
      ],
    });
    expect(grants.status, JSON.stringify(grants.body)).toBe(200);
  });

  it("lists the default classes; members do not see the allowed roles", async () => {
    const list = await viewer.get(`${P()}/security-classes`);
    expect(list.status).toBe(200);
    expect(list.body.map((c: { code: string }) => c.code)).toEqual(["open", "internal", "sensitive"]);
    const en = await app.inject({ method: "GET", url: `/api/v1${P()}/security-classes`, headers: { cookie: (await login("viewer@sc.test")), "x-sitekeep-language": "en" } });
    expect(en.json().map((c: { name: string }) => c.name)).toEqual(["Public", "Internal", "Sensitive"]);
  });

  it("only a project administrator saves the list; a role not in the project is refused", async () => {
    const classes = (await admin.get(`${P()}/security-classes`)).body;
    expect((await editor.put(`${P()}/security-classes`, { classes })).status).toBe(403);
    const withBadRole = classes.map((c: { code: string }) => (c.code === "sensitive" ? { ...c, allowedRoleIds: ["00000000-0000-4000-8000-000000000000"] } : c));
    expect((await admin.put(`${P()}/security-classes`, { classes: withBadRole })).status).toBe(400);
    const saved = await admin.put(`${P()}/security-classes`, {
      classes: classes.map((c: { code: string }) => (c.code === "sensitive" ? { ...c, allowedRoleIds: [roleId] } : c)),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.find((c: { code: string }) => c.code === "sensitive").allowedRoleIds).toEqual([roleId]);
    expect(await audits("project.security_classes_updated", pid)).toHaveLength(1);
  });

  it("files inherit the folder's class; a subfolder and its files inherit too", async () => {
    const up = await admin.upload(`${P()}/folders/${folderId}/files`, "plan.txt", "plan");
    planFileId = up.body.results[0].fileId;
    const plan = await viewer.get(`${P()}/files/${planFileId}`);
    expect(plan.body).toMatchObject({ securityClass: "open", securityClassName: "Açık", securityClassOwn: null, canDownload: true });

    const secret = await admin.post(`${P()}/folders`, { parentId: folderId, name: "Gizli", securityClass: "sensitive" });
    expect(secret.status, JSON.stringify(secret.body)).toBe(200);
    secretFolderId = secret.body.id;
    expect(secret.body).toMatchObject({ securityClass: "sensitive", securityClassOwn: "sensitive" });
    const sub = await admin.post(`${P()}/folders`, { parentId: secretFolderId, name: "Alt" });
    subFolderId = sub.body.id;
    expect(sub.body).toMatchObject({ securityClass: "sensitive", securityClassOwn: null });

    const pdf = await admin.upload(`${P()}/folders/${subFolderId}/files`, "kesit.pdf", await samplePdf());
    expect(pdf.status, JSON.stringify(pdf.body)).toBe(200);
    secretFileId = pdf.body.results[0].fileId;
    const file = await admin.get(`${P()}/files/${secretFileId}`);
    expect(file.body).toMatchObject({ securityClass: "sensitive", securityClassName: "Hassas", securityClassOwn: null });
    secretVersionId = file.body.latest.id;
  });

  it("a Hassas file is hidden from members outside its roles: not listed, not opened, not downloaded", async () => {
    const contents = await viewer.get(`${P()}/folders/${folderId}/contents`);
    expect(contents.body.folders.map((f: { name: string }) => f.name)).not.toContain("Gizli");
    expect((await viewer.get(`${P()}/folders/${secretFolderId}/contents`)).status).toBe(404);
    expect((await viewer.get(`${P()}/files/${secretFileId}`)).status).toBe(404);
    expect((await viewer.get(`${P()}/versions/${secretVersionId}/download`)).status).toBe(404);
    expect((await viewer.get(`${P()}/versions/${secretVersionId}/pdf`)).status).toBe(404);
    const search = await viewer.get(`${P()}/search?q=kesit`);
    expect(search.body.results).toEqual([]);
    // The editor has edit on the parent folder but no role: the same.
    expect((await editor.get(`${P()}/files/${secretFileId}`)).status).toBe(404);
  });

  it("the allowed role sees it, downloads a watermarked PDF and every access is logged", async () => {
    const file = await cleared.get(`${P()}/files/${secretFileId}`);
    expect(file.status).toBe(200);
    expect(file.body.watermark).toMatch(/^Hassas · cleared <cleared@sc\.test> · \d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
    const original = await samplePdf();
    const dl = await cleared.get(`${P()}/versions/${secretVersionId}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers["content-type"]).toBe("application/pdf");
    expect(dl.raw.length).toBeGreaterThan(original.length);
    const stamped = await PDFDocument.load(dl.raw);
    expect(stamped.getPageCount()).toBe(1);
    const viewed = await cleared.get(`${P()}/versions/${secretVersionId}/pdf`);
    expect(viewed.status).toBe(200);
    expect(viewed.headers["cache-control"]).toBe("private, no-store");
    const clearedId = await userId("cleared@sc.test");
    const logged = (await audits("file.class_access", secretFileId)).filter((r) => r.userId === clearedId);
    expect(logged.map((r) => (r.details as { kind: string }).kind).sort()).toEqual(["download", "metadata", "pdf"]);
    expect(logged.every((r) => (r.details as { securityClass: string }).securityClass === "sensitive")).toBe(true);
    // A file of Açık writes no class_access rows.
    await viewer.get(`${P()}/files/${planFileId}`);
    expect(await audits("file.class_access", planFileId)).toHaveLength(0);
  });

  it("an editor raises a file; only a project administrator lowers it; both are logged", async () => {
    const raise = await editor.patch(`${P()}/files/${planFileId}`, { securityClass: "internal" });
    expect(raise.status, JSON.stringify(raise.body)).toBe(200);
    expect(raise.body).toMatchObject({ securityClass: "internal", securityClassOwn: "internal" });
    const lower = await editor.patch(`${P()}/files/${planFileId}`, { securityClass: null });
    expect(lower.status).toBe(403);
    expect((await editor.patch(`${P()}/files/${planFileId}`, { securityClass: "secret-x" })).status).toBe(400);
    // A class that hides (Hassas) takes the file from everyone outside its roles: project administrators only.
    const hide = await editor.patch(`${P()}/files/${planFileId}`, { securityClass: "sensitive" });
    expect(hide.status).toBe(403);
    expect(hide.body.message).toContain("yalnız proje yöneticisi");
    const back = await admin.patch(`${P()}/files/${planFileId}`, { securityClass: null });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ securityClass: "open", securityClassOwn: null });
    const changes = await audits("file.security_class_changed", planFileId);
    expect(changes.map((r) => [(r.details as { from: string }).from, (r.details as { to: string }).to, r.userId])).toEqual([
      ["open", "internal", await userId("editor@sc.test")],
      ["internal", "open", await userId("admin@sc.test")],
    ]);
  });

  it("a folder is raised by whoever manages it and lowered only by a project administrator", async () => {
    const f = await admin.post(`${P()}/folders`, { parentId: folderId, name: "Teklif" });
    teklifId = f.body.id;
    const grant = await admin.put(`${P()}/folders/${f.body.id}/permissions`, { entries: [{ subjectType: "user", subjectId: await userId("editor@sc.test"), level: "manage" }] });
    expect(grant.status).toBe(200);
    expect((await editor.patch(`${P()}/folders/${f.body.id}`, { securityClass: "internal" })).status).toBe(200);
    expect((await editor.patch(`${P()}/folders/${f.body.id}`, { securityClass: "open" })).status).toBe(403);
    expect((await editor.patch(`${P()}/folders/${f.body.id}`, { securityClass: null })).status).toBe(403);
    expect((await admin.patch(`${P()}/folders/${f.body.id}`, { securityClass: null })).body).toMatchObject({ securityClass: "open", securityClassOwn: null });
    expect(await audits("folder.security_class_changed", f.body.id)).toHaveLength(2);
  });

  it("moving a file into a lower folder keeps its class unless a project administrator moves it", async () => {
    const up = await cleared.upload(`${P()}/folders/${subFolderId}/files`, "not.txt", "not");
    const id = up.body.results[0].fileId;
    notFileId = id;
    const moved = await cleared.patch(`${P()}/files/${id}`, { folderId });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ folderId, securityClass: "sensitive", securityClassOwn: "sensitive" });
    // Still hidden from the viewer in the open folder.
    expect((await viewer.get(`${P()}/folders/${folderId}/contents`)).body.files.map((x: { name: string }) => x.name)).not.toContain("not.txt");
  });

  it("Kurum İçi: no public link; Hassas: no copy or zip for people outside the role", async () => {
    await admin.patch(`${P()}/files/${planFileId}`, { securityClass: "internal" });
    const plan = await viewer.get(`${P()}/files/${planFileId}`);
    expect(plan.body.canDownload).toBe(true);
    const share = await viewer.post(`${P()}/shares`, { versionIds: [plan.body.latest.id], title: "Plan" });
    expect(share.status).toBe(403);
    // A project administrator is never held back.
    expect((await admin.post(`${P()}/shares`, { versionIds: [plan.body.latest.id], title: "Plan" })).status).toBe(200);
  });

  it("through an API token (MCP) or OpenCDE a class closed to outside connections gives metadata, not content", async () => {
    // Kurum İçi closed to outside connections for everyone outside the (empty) role list.
    const classes = (await admin.get(`${P()}/security-classes`)).body;
    const saved = await admin.put(`${P()}/security-classes`, {
      classes: classes.map((c: { code: string }) => (c.code === "internal" ? { ...c, restrictOutbound: true } : c)),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const token = newToken("api");
    await handle.db.insert(tokens).values({ userId: await userId("viewer@sc.test"), kind: "api", name: "mcp", tokenHash: hashToken(token), scope: "read", projectIds: null });
    const mcp = client({ token });
    const meta = await mcp.get(`${P()}/files/${planFileId}`);
    expect(meta.status).toBe(200);
    expect(meta.body).toMatchObject({ securityClass: "internal", canDownload: false });
    const dl = await mcp.get(`${P()}/versions/${meta.body.latest.id}/download`);
    expect(dl.status).toBe(403);
    expect(dl.body.message).toContain("dış bağlantılara");
    expect((await mcp.get(`${P()}/versions/${meta.body.latest.id}/media`)).status).not.toBe(200);
    // The same person in the browser still downloads it.
    expect((await viewer.get(`${P()}/versions/${meta.body.latest.id}/download`)).status).toBe(200);
    // OpenCDE Documents: the metadata carries the class; the content does not leave.
    const auth = { authorization: `Bearer ${token}` };
    const od = await app.inject({ method: "GET", url: `/documents/1.0/documents/${planFileId}/versions/1/metadata`, headers: auth });
    expect(od.statusCode, od.body).toBe(200);
    expect(od.json().metadata).toEqual(expect.arrayContaining([{ name: "security_class", value: ["internal"], data_type: "string" }]));
    const odl = await app.inject({ method: "GET", url: `/documents/1.0/documents/${planFileId}/versions/1/download`, headers: auth });
    expect(odl.statusCode).toBe(403);
    // A Hassas file stays hidden from that token altogether.
    expect((await app.inject({ method: "GET", url: `/documents/1.0/documents/${secretFileId}/versions/1/metadata`, headers: auth })).statusCode).toBe(404);
  });

  it("search filters by class and leaves out what the caller may not see", async () => {
    const internal = await cleared.get(`${P()}/search?securityClass=internal`);
    expect(internal.body.results.map((r: { name: string }) => r.name)).toEqual(["plan.txt"]);
    const sensitive = await cleared.get(`${P()}/search?securityClass=sensitive`);
    expect(sensitive.body.results.map((r: { name: string }) => r.name).sort()).toEqual(["kesit.pdf", "not.txt"]);
    expect((await viewer.get(`${P()}/search?securityClass=sensitive`)).body.results).toEqual([]);
  });

  it("only a project administrator gives a folder a class that hides it, even a member of the allowed role", async () => {
    const res = await cleared.post(`${P()}/folders`, { parentId: folderId, name: "Gizli 2", securityClass: "sensitive" });
    expect(res.status).toBe(403);
    expect((await cleared.patch(`${P()}/folders/${teklifId}`, { securityClass: "sensitive" })).status).toBe(403);
  });

  it("a file raised on its own is hidden outside the documents routes too: sheets rule, OData feed", async () => {
    const viewerUser = (await handle.db.select().from(users).where(eq(users.email, "viewer@sc.test")))[0]!;
    const a = await projectAccess(handle.db, pid, { id: viewerUser.id, email: viewerUser.email, name: viewerUser.name, isAdmin: false, companyId: null });
    const tree = await FolderTree.load(handle.db, pid);
    const [notRow] = await handle.db.select().from(files).where(eq(files.id, notFileId));
    const [planRow] = await handle.db.select().from(files).where(eq(files.id, planFileId));
    expect(canSeeFile(tree, a, notRow!)).toBe(false);
    expect(canSeeFile(tree, a, planRow!)).toBe(true);
    expect((await admin.put("/admin/privacy/connections/odata", { enabled: true })).status).toBe(200);
    const token = newToken("api");
    await handle.db.insert(tokens).values({ userId: viewerUser.id, kind: "api", name: "bi", tokenHash: hashToken(token), scope: "read", projectIds: null });
    const feed = await client({ token }).get("/odata/Documents");
    expect(feed.status, JSON.stringify(feed.body)).toBe(200);
    const names = feed.body.value.map((d: { Name: string }) => d.Name);
    expect(names).toContain("plan.txt");
    expect(names).not.toContain("not.txt");
    expect(names).not.toContain("kesit.pdf");
  });

  it("review: the side-by-side content of a Hassas file is refused outside its roles; the approved copy stays Hassas", async () => {
    const viewerId = await userId("viewer@sc.test");
    const adminId = await userId("admin@sc.test");
    const steps = [{ name: "Kontrol", assignees: [{ type: "user", id: viewerId }, { type: "user", id: adminId }], rule: "any", days: 3, outcomes: ["approved", "rejected"] }];
    const template = await admin.post(`${P()}/workflow-templates`, { kind: "review", name: "Tek adım", steps });
    expect(template.status, JSON.stringify(template.body)).toBe(200);
    const notVersion = (await cleared.get(`${P()}/files/${notFileId}`)).body.latest.id;
    // A member outside the role cannot even put the file into a review.
    expect((await editor.post(`${P()}/reviews`, { name: "Yok", templateId: template.body.id, versionIds: [notVersion] })).status).toBe(404);
    const review = await cleared.post(`${P()}/reviews`, { name: "Gizli kontrol", templateId: template.body.id, versionIds: [notVersion], targetFolderId: teklifId });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const R = `${P()}/reviews/${review.body.id}`;
    const rf = review.body.files[0].id as string;
    expect((await viewer.get(`${R}/files/${rf}/content`)).status).toBe(404);
    const own = await cleared.get(`${R}/files/${rf}/content`);
    expect(own.status).toBe(200);
    expect(own.headers["cache-control"]).toBe("private, no-store");
    expect((await viewer.get(`${R}/files/${rf}/download`)).status).toBe(404);
    const submit = await admin.post(`${R}/submit`, { files: [{ reviewFileId: rf, outcome: "approved", comment: "tamam" }] });
    expect(submit.status, JSON.stringify(submit.body)).toBe(200);
    const copies = await handle.db.select().from(files).where(and(eq(files.folderId, teklifId), eq(files.name, "not.txt")));
    expect(copies).toHaveLength(1);
    expect(copies[0]!.securityClass).toBe("sensitive");
    expect((await viewer.get(`${P()}/files/${copies[0]!.id}`)).status).toBe(404);
  });

  it("a copy never lowers the class: inherited Hassas becomes the copy's own class in an open folder", async () => {
    const copy = await cleared.post(`${P()}/files/${secretFileId}/copy`, { folderId: teklifId, name: "kesit-kopya.pdf" });
    expect(copy.status, JSON.stringify(copy.body)).toBe(200);
    expect(copy.body).toMatchObject({ securityClass: "sensitive", securityClassOwn: "sensitive" });
    const tree = await FolderTree.load(handle.db, pid);
    expect(tree.copyClass({ folderId: subFolderId, securityClass: null }, teklifId)).toBe("sensitive");
    expect(tree.copyClass({ folderId: teklifId, securityClass: null }, subFolderId)).toBeNull();
  });

  it("a member of the allowed role still cannot raise a FILE to a class that hides; only a project administrator can", async () => {
    const res = await cleared.patch(`${P()}/files/${planFileId}`, { securityClass: "sensitive" });
    expect(res.status).toBe(403);
    expect(res.body.message).toContain("yalnız proje yöneticisi");
  });

  it("a watermarked class fails closed: a PDF that cannot be stamped (encrypted) is refused, not sent unstamped", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const plain = Buffer.from(await doc.save({ useObjectStreams: false })).toString("latin1");
    // Mark it encrypted: pdf-lib refuses to load it without ignoreEncryption.
    const encrypted = Buffer.from(plain.replace(/trailer\s*<</, "trailer\n<<\n/Encrypt 1 0 R"), "latin1");
    expect(encrypted.toString("latin1")).toContain("/Encrypt 1 0 R");
    const up = await cleared.upload(`${P()}/folders/${subFolderId}/files`, "sifreli.pdf", new Uint8Array(encrypted));
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const v = (await cleared.get(`${P()}/files/${up.body.results[0].fileId}`)).body.latest.id;
    const dl = await cleared.get(`${P()}/versions/${v}/download`);
    expect(dl.status).toBe(422);
    expect(dl.body.message).toContain("filigran");
    expect((await cleared.get(`${P()}/versions/${v}/pdf`)).status).toBe(422);
  });

  it("restrictDownload without hiding: the browser user sees the file but /download, /pdf and /media are refused", async () => {
    const classes = (await admin.get(`${P()}/security-classes`)).body;
    const saved = await admin.put(`${P()}/security-classes`, {
      classes: classes.map((c: { code: string }) => (c.code === "internal" ? { ...c, restrictDownload: true } : c)),
    });
    expect(saved.status).toBe(200);
    const pdf = await admin.upload(`${P()}/folders/${folderId}/files`, "teklif.pdf", await samplePdf());
    const pdfId = pdf.body.results[0].fileId;
    expect((await admin.patch(`${P()}/files/${pdfId}`, { securityClass: "internal" })).status).toBe(200);
    const meta = await viewer.get(`${P()}/files/${pdfId}`);
    expect(meta.status).toBe(200);
    expect(meta.body.canDownload).toBe(false);
    expect((await viewer.get(`${P()}/versions/${meta.body.latest.id}/download`)).status).toBe(403);
    expect((await viewer.get(`${P()}/versions/${meta.body.latest.id}/pdf`)).status).toBe(403);
    const plan = (await viewer.get(`${P()}/files/${planFileId}`)).body;
    expect(plan.securityClass).toBe("internal");
    expect((await viewer.get(`${P()}/versions/${plan.latest.id}/media`)).status).toBe(403);
    // A project administrator is not held back.
    expect((await admin.get(`${P()}/versions/${meta.body.latest.id}/pdf`)).status).toBe(200);
    await admin.put(`${P()}/security-classes`, { classes });
  });

  it("the archive copy of a publication keeps its class", async () => {
    const pub = await admin.post(`${P()}/folders`, { parentId: folderId, name: "Yayın" });
    const arch = await admin.post(`${P()}/folders`, { parentId: folderId, name: "Arşiv" });
    expect((await admin.patch(`${P()}/folders/${pub.body.id}`, { state: "published" })).status).toBe(200);
    expect((await admin.patch(`${P()}/folders/${arch.body.id}`, { state: "archived" })).status).toBe(200);
    const up = await admin.upload(`${P()}/folders/${pub.body.id}/files`, "yayin.pdf", await samplePdf());
    const fileId = up.body.results[0].fileId;
    expect((await admin.patch(`${P()}/files/${fileId}`, { securityClass: "sensitive" })).status).toBe(200);
    const [row] = await handle.db.select().from(files).where(eq(files.id, fileId));
    const adminId = await userId("admin@sc.test");
    const { archived } = await archiveCurrentPublications(handle.db, {
      projectId: pid,
      tree: await FolderTree.load(handle.db, pid),
      archiveFolderId: arch.body.id,
      containerId: row!.containerId,
      newStorageKey: "another-version",
      targetFolderId: pub.body.id,
      targetName: "yayin.pdf",
      review: { id: randomUUID(), code: null, number: 1, createdBy: adminId },
      actorId: adminId,
    });
    expect(archived).toHaveLength(1);
    const [copy] = await handle.db.select().from(files).where(eq(files.id, archived[0]!.fileId));
    expect(copy!.folderId).not.toBe(pub.body.id);
    expect(copy!.securityClass).toBe("sensitive");
  });

  it("a file raised on its own stays hidden in locations, assets, work links and the OpenCDE picker", async () => {
    const viewerUser = (await handle.db.select().from(users).where(eq(users.email, "viewer@sc.test")))[0]!;
    const viewerAccess = await projectAccess(handle.db, pid, { id: viewerUser.id, email: viewerUser.email, name: viewerUser.name, isAdmin: false, companyId: null });
    const notVersion = (await admin.get(`${P()}/files/${notFileId}`)).body.latest.id;
    // Work links.
    await expect(checkLinkTarget(handle.db, viewerAccess, { kind: "file_version", targetId: notVersion }, null)).rejects.toMatchObject({ status: 404 });
    const planVersion = (await admin.get(`${P()}/files/${planFileId}`)).body.latest.id;
    await expect(checkLinkTarget(handle.db, viewerAccess, { kind: "file_version", targetId: planVersion }, null)).resolves.toBeUndefined();
    // Locations: the link label is withheld and the viewer cannot link it.
    const loc = await admin.post(`${P()}/locations`, { name: "Kat 1" });
    expect(loc.status, JSON.stringify(loc.body)).toBe(200);
    expect((await admin.put(`${P()}/location-links`, { kind: "file", targetId: notFileId, locationId: loc.body.id })).status).toBe(200);
    const links = await viewer.get(`${P()}/location-links?targetId=${notFileId}`);
    expect(JSON.stringify(links.body)).not.toContain("not.txt");
    expect((await viewer.put(`${P()}/location-links`, { kind: "file", targetId: notFileId, locationId: loc.body.id })).status).toBe(404);
    // Assets: the document is not linked by someone who cannot see it, nor listed for them.
    const asset = await admin.post(`${P()}/assets`, { code: "PANO-1", name: "Pano", documentFileIds: [notFileId, planFileId] });
    expect(asset.status, JSON.stringify(asset.body)).toBe(200);
    const list = await editor.get(`${P()}/assets`);
    const docs = JSON.stringify(list.body);
    expect(docs).toContain("plan.txt");
    expect(docs).not.toContain("not.txt");
    expect((await editor.post(`${P()}/assets`, { code: "PANO-2", name: "Pano 2", documentFileIds: [notFileId] })).status).toBe(404);
    // OpenCDE document picker (select documents) of the viewer.
    const token = newToken("api");
    await handle.db.insert(tokens).values({ userId: viewerUser.id, kind: "api", name: "picker", tokenHash: hashToken(token), scope: "read", projectIds: null });
    const start = await app.inject({
      method: "POST",
      url: "/documents/1.0/select-documents",
      headers: { authorization: `Bearer ${token}` },
      payload: { callback: { url: "http://127.0.0.1:53111/cde-callback", expires_in: 600 } },
    });
    expect(start.statusCode, start.body).toBe(200);
    const key = new URL(start.json().select_documents_url).searchParams.get("key")!;
    const picked = await viewer.get(`/opencde/sessions/${key}/projects/${pid}/documents?q=txt`);
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const names = picked.body.map((r: { name: string }) => r.name);
    expect(names).toContain("plan.txt");
    expect(names).not.toContain("not.txt");
  });

  it("a class still used by a folder or file cannot be removed from the list", async () => {
    const classes = (await admin.get(`${P()}/security-classes`)).body.filter((c: { code: string }) => c.code !== "sensitive");
    const res = await admin.put(`${P()}/security-classes`, { classes });
    expect(res.status).toBe(409);
  });
});
