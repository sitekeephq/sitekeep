/**
 * Desktop view (#207 P3, #307; docs/features/WEBDAV.md): a WebDAV view of the documents at
 * /api/v1/dav/<PROJECT CODE>/<folder>/<…>/<file>, for Windows Explorer ("Ağ konumu ekle" / "Ağ sürücüsüne
 * bağlan"), macOS Finder ("Sunucuya Bağlan") and WebDAV clients (rclone, Cyberduck, WinSCP).
 *
 * - Off by default: a system administrator turns it on in Gizlilik Merkezi → Dış Bağlantılar ("webdav");
 *   off, every DAV address answers 404. The kill switch suspends API keys, and so this view.
 * - Saving is a second switch ("webdav_write", off by default; SITEKEEP_WEBDAV_WRITE=off forces it off).
 *   Off, the view is read-only (DAV class 1, so Explorer and Finder mount it read-only) and writes answer 405.
 * - Authentication: an API key as the Basic password (user name ignored) or as Bearer; never a session.
 *   Saving needs a key with write scope; a read key gets 403 on every write.
 * - Exactly the app's permissions and rules: reads as in the folder view (security classes included);
 *   writes go through the same service functions as the app's upload, rename / move, copy, delete and
 *   new-folder routes (folder rights, review gate, naming standard, CDE state and code guards, required
 *   attributes, previews / indexing / automatic reviews, audit). A rule that refuses answers 403 with the reason.
 * - PUT on a document stores a new version (never overwrites history); identical content and empty bodies
 *   add nothing. Temporary and system files of desktop clients never become documents (webdav/scratch.ts).
 * - LOCK / UNLOCK use the editor locks of the app (wopi_locks, editor "webdav"): the web app shows who is
 *   editing, and nobody else (WebDAV or browser editor) can save over the lock.
 */
import { pipeline, Transform, type Readable } from "node:stream";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { can, splitExtension, validateName } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { FolderTree, projectAccess, requireAction, tokenAllowsProject, type ProjectAccess } from "../core/security/access.js";
import { audit, clientInfo } from "../core/platform/audit.js";
import { HttpError, forbidden, notFound } from "../core/platform/http.js";
import type { StoredObject } from "../core/platform/storage.js";
import type { Db } from "../db/index.js";
import { fileVersions, files, projectMembers, projects, wopiLocks } from "../db/schema.js";
import { getSetting, putSetting } from "../ai/settings.js";
import { msg, requestLanguage, type Msg } from "../i18n/index.js";
import { activeEditLock, addVersion, afterVersionAdded, newVersionBlocker, type FileRow, type VersionRow } from "../files/new-version.js";
import { copyFile, deleteFile, fileVisibleTo, requireDownload, updateFile, type WriteContext } from "../modules/documents/files.js";
import { createFolder, deleteFolder, folderCreateSchema, folderUpdateSchema, updateFolder } from "../modules/documents/folders.js";
import { effectiveDefinitions, freeAttributeErrors } from "../modules/documents/attributes.js";
import { standardForFolder } from "../modules/documents/naming-routes.js";
import { assertDirectWriteAllowed } from "../workflow/service.js";
import { logClassAccess, watermarkText } from "../core/security/security-classes.js";
import { watermarkPdf } from "../previews/watermark.js";
import { projectArchivedError, projectClosedError } from "../closeout/closed.js";
import { DavScratch, isScratchName, newLockToken, type ScratchEntry } from "./scratch.js";

export const WEBDAV_SETTING = "integrations.webdav";
export const DAV_PREFIX = "/api/v1/dav";
/** Lock timeout when the client asks for none or for more (seconds). */
export const LOCK_DEFAULT_SECONDS = 30 * 60;
export const LOCK_MAX_SECONDS = 60 * 60;

interface WebdavSettings {
  enabled?: boolean;
  /** Saving through the view (#307); off unless an administrator turns it on. */
  write?: boolean;
}

const settingsOf = (db: Db) => getSetting<WebdavSettings>(db, WEBDAV_SETTING, {});

export async function webdavEnabled(db: Db): Promise<boolean> {
  return (await settingsOf(db)).enabled === true;
}

export async function setWebdavEnabled(db: Db, enabled: boolean, userId: string): Promise<void> {
  await putSetting(db, WEBDAV_SETTING, { ...(await settingsOf(db)), enabled }, userId);
}

/** SITEKEEP_WEBDAV_WRITE=off (0, false, no) keeps saving off whatever the switch says. */
export const webdavWriteForcedOff = () => /^(0|off|false|no)$/i.test((process.env.SITEKEEP_WEBDAV_WRITE ?? "").trim());

/** The administrator's switch for saving (the view itself may still be off). */
export async function webdavWriteSwitch(db: Db): Promise<boolean> {
  return (await settingsOf(db)).write === true;
}

/** True when clients may save: the view is on, saving is on and not forced off by the environment. */
export async function webdavWriteEnabled(db: Db): Promise<boolean> {
  const s = await settingsOf(db);
  return s.enabled === true && s.write === true && !webdavWriteForcedOff();
}

export async function setWebdavWriteEnabled(db: Db, write: boolean, userId: string): Promise<void> {
  await putSetting(db, WEBDAV_SETTING, { ...(await settingsOf(db)), write }, userId);
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SUPPORTED_LOCK =
  "<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>";

/** One <D:response> of a PROPFIND answer. */
export function davEntry(
  href: string,
  e: { collection: boolean; name: string; size?: number; modified?: Date; created?: Date; etag?: string; type?: string; lockable?: boolean },
): string {
  const props = [
    `<D:displayname>${xml(e.name)}</D:displayname>`,
    e.collection ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>",
    ...(e.collection ? [] : [`<D:getcontentlength>${e.size ?? 0}</D:getcontentlength>`, `<D:getcontenttype>${xml(e.type ?? "application/octet-stream")}</D:getcontenttype>`]),
    ...(e.modified ? [`<D:getlastmodified>${e.modified.toUTCString()}</D:getlastmodified>`] : []),
    ...(e.created ? [`<D:creationdate>${e.created.toISOString()}</D:creationdate>`] : []),
    ...(e.etag ? [`<D:getetag>"${xml(e.etag)}"</D:getetag>`] : []),
    ...(e.lockable ? [SUPPORTED_LOCK, "<D:lockdiscovery/>"] : []),
  ].join("");
  return `<D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

export function multistatus(entries: string[], ns = ""): string {
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"${ns}>${entries.join("")}</D:multistatus>`;
}

/** Path segments of a DAV URL (or path) after the prefix, decoded and in NFC (Finder sends NFD names). */
export function davSegments(url: string): string[] {
  const path = url.split("?")[0]!.slice(DAV_PREFIX.length);
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s).normalize("NFC");
      } catch {
        return s.normalize("NFC");
      }
    });
}

const hrefOf = (segments: string[], collection: boolean) => `${DAV_PREFIX}/${segments.map(encodeURIComponent).join("/")}${collection && segments.length ? "/" : ""}`;

interface Place {
  a: ProjectAccess;
  tree: FolderTree;
}

type Target =
  | { kind: "root" }
  | { kind: "folder"; p: Place; folderId: string; name: string }
  /** `shown`: visible to the caller and not set aside by them (webdav/scratch.ts). */
  | { kind: "file"; p: Place; folderId: string; name: string; file: FileRow; version: VersionRow; shown: boolean }
  | { kind: "scratch"; p: Place; folderId: string; name: string; entry: ScratchEntry }
  | { kind: "none"; p: Place; folderId: string; name: string };

async function readableProjects(db: Db, user: NonNullable<FastifyRequest["user"]>) {
  const rows = user.isAdmin
    ? await db.select().from(projects).where(eq(projects.archived, false)).orderBy(asc(projects.code))
    : (
        await db
          .select({ p: projects })
          .from(projectMembers)
          .innerJoin(projects, eq(projects.id, projectMembers.projectId))
          .where(and(eq(projectMembers.userId, user.id), eq(projects.archived, false)))
          .orderBy(asc(projects.code))
      ).map((r) => r.p);
  return rows.filter((p) => tokenAllowsProject(user, p.id));
}

async function currentFiles(db: Db, folderId: string, name?: string) {
  return db
    .select({ file: files, version: fileVersions })
    .from(files)
    .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
    .where(and(eq(files.folderId, folderId), isNull(files.deletedAt), ...(name !== undefined ? [eq(files.name, name)] : [])))
    .orderBy(asc(files.name));
}

function sendDav(reply: FastifyReply, body: string, status = 207) {
  return reply.code(status).header("content-type", 'application/xml; charset="utf-8"').send(body);
}

const davError = (status: number, code: string, m: Msg) => new HttpError(status, code, m);

/**
 * Write answers for WebDAV clients: a rule that refuses (400 from the app's routes, an invalid name)
 * becomes 403 with the same reason; a parent folder that is missing is 409 (RFC 4918).
 */
function davWriteError(err: unknown): unknown {
  if (err instanceof ZodError) return davError(403, "dav_invalid_name", msg("webdav:errors.invalidName"));
  if (err instanceof HttpError && err.status === 400) {
    return new HttpError(403, err.code, err.text ?? err.msg ?? err.message, err.details);
  }
  return err;
}

function lockTokens(header: unknown): string[] {
  return [...String(header ?? "").matchAll(/<(opaquelocktoken:[^>]+)>/g)].map((m) => m[1]!);
}

function lockSeconds(header: unknown): number {
  const m = /Second-(\d+)/i.exec(String(header ?? ""));
  return m ? Math.max(1, Math.min(Number(m[1]), LOCK_MAX_SECONDS)) : LOCK_DEFAULT_SECONDS;
}

function lockAnswer(href: string, token: string, seconds: number, owner: string, depth = "0") {
  return `<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>${depth}</D:depth>${owner ? `<D:owner><D:href>${xml(owner)}</D:href></D:owner>` : ""}<D:timeout>Second-${seconds}</D:timeout><D:locktoken><D:href>${xml(token)}</D:href></D:locktoken><D:lockroot><D:href>${xml(href)}</D:href></D:lockroot></D:activelock></D:lockdiscovery></D:prop>`;
}

/** Text content of the <owner> element of a LOCK request (tags stripped: the client's prefixes are not ours). */
function lockOwner(body: string): string {
  const m = /<(?:[\w-]+:)?owner\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?owner>/i.exec(body);
  return m ? m[1]!.replace(/<[^>]*>/g, "").trim().slice(0, 200) : "";
}

/** Names of the properties a PROPPATCH sets or removes, with the namespace declarations they need. */
function proppatchProps(body: string): string[] {
  const decls = new Map<string, string>();
  for (const m of body.matchAll(/xmlns(?::([\w-]+))?="([^"]*)"/g)) decls.set(m[1] ?? "", m[2]!);
  const names: string[] = [];
  for (const block of body.matchAll(/<(?:[\w-]+:)?prop\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?prop>/g)) {
    // Direct children only: a start tag right at depth 0 of the prop block.
    let depth = 0;
    for (const t of block[1]!.matchAll(/<(\/?)([\w-]+:)?([\w-]+)[^>]*?(\/?)>/g)) {
      const [, close, prefix, local, selfClose] = t;
      if (close) {
        depth--;
        continue;
      }
      if (depth === 0) {
        const p = prefix ? prefix.slice(0, -1) : "";
        if (p === "D" && decls.get("D") === "DAV:") names.push(`<D:${local}/>`);
        else if (p) names.push(`<${p}:${local} xmlns:${p}="${xml(decls.get(p) ?? "")}"/>`);
        else names.push(`<${local} xmlns="${xml(decls.get("") ?? "DAV:")}"/>`);
      }
      if (!selfClose) depth++;
    }
  }
  return names;
}

/** Request body as text (PROPFIND, LOCK, PROPPATCH; read by the scope's parser, at most 1 MB). */
async function bodyText(req: FastifyRequest): Promise<string> {
  return typeof req.body === "string" ? req.body : "";
}

export async function webdavRoutes(api: FastifyInstance, deps: AppDeps) {
  await api.register(async (dav) => davScope(dav, deps));
}

async function davScope(api: FastifyInstance, deps: AppDeps) {
  const { db, storage, jobs } = deps;
  const maxBytes = deps.maxUploadBytes ?? 20 * 1024 * 1024 * 1024;
  const scratch = new DavScratch(storage);
  scratch.start();
  api.addHook("onClose", async () => scratch.stop());

  // Bodies: PUT streams straight to storage (never buffered); the XML of PROPFIND, LOCK and PROPPATCH is
  // read as text (1 MB at most). Only in this scope: the rest of the API keeps its parsers.
  api.removeAllContentTypeParsers();
  api.addContentTypeParser("*", (req, payload, done) => {
    if (req.method === "PUT") return done(null);
    let size = 0;
    const chunks: Buffer[] = [];
    payload.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 1024 * 1024) chunks.push(c);
    });
    payload.on("end", () => (size > 1024 * 1024 ? done(davError(413, "dav_body_too_large", msg("webdav:errors.bodyTooLarge")), undefined) : done(null, Buffer.concat(chunks).toString("utf8"))));
    payload.on("error", (err) => done(err, undefined));
  });

  const guard = async () => {
    if (!(await webdavEnabled(db))) throw notFound(msg("webdav:entities.path"));
  };
  const writeGuard = async () => {
    await guard();
    if (!(await webdavWriteEnabled(db))) throw davError(405, "dav_read_only", msg("webdav:errors.readOnly"));
  };
  /** A closed or archived project is read-only, as in the app (closeout/closed.ts). */
  const projectWritable = (a: ProjectAccess) => {
    if (a.project.closedAt) throw projectClosedError();
    if (a.project.archived) throw projectArchivedError();
  };
  // Clients without credentials get a Basic challenge (Explorer and Finder then ask for the key).
  api.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode === 401 && req.url.startsWith(DAV_PREFIX)) void reply.header("WWW-Authenticate", 'Basic realm="SiteKeep", charset="UTF-8"');
    return payload;
  });

  /**
   * What a path names. `write`: a missing folder on the way is 409 (RFC 4918: the parent of a PUT or MKCOL
   * must exist); for reads it is 404 like anything hidden.
   */
  async function resolve(req: FastifyRequest, segments: string[], write = false): Promise<Target> {
    if (!segments.length) return { kind: "root" };
    const user = req.user!;
    const [code, ...rest] = segments;
    const project = (await readableProjects(db, user)).find((p) => p.code === code);
    if (!project) throw notFound(msg("webdav:entities.path"));
    const a = await projectAccess(db, project.id, user);
    const tree = await FolderTree.load(db, project.id);
    const p: Place = { a, tree };
    let folderId = project.rootFolderId!;
    if (!rest.length) return { kind: "folder", p, folderId, name: project.code };
    for (let i = 0; i < rest.length - 1; i++) {
      const sub = (tree.children.get(folderId) ?? []).find((f) => f.name === rest[i] && tree.visible(a.principal, f.id));
      if (!sub) throw write ? davError(409, "dav_no_parent", msg("webdav:errors.noParent")) : notFound(msg("webdav:entities.path"));
      folderId = sub.id;
    }
    const name = rest[rest.length - 1]!;
    const sub = (tree.children.get(folderId) ?? []).find((f) => f.name === name && tree.visible(a.principal, f.id));
    if (sub) return { kind: "folder", p, folderId: sub.id, name };
    const [hit] = await currentFiles(db, folderId, name);
    if (hit) {
      const shown = fileVisibleTo(tree, a, hit.file) && !scratch.isSetAside(user.id, hit.file.id);
      return { kind: "file", p, folderId, name, file: hit.file, version: hit.version, shown };
    }
    const entry = scratch.get(user.id, folderId, name);
    if (entry) return { kind: "scratch", p, folderId, name, entry };
    return { kind: "none", p, folderId, name };
  }

  /** The caller's own WebDAV lock, none, or 423 when someone else (or a browser editor) holds the file. */
  async function lockOf(fileId: string, userId: string): Promise<"none" | "mine"> {
    const lock = await activeEditLock(db, fileId);
    if (!lock) return "none";
    if (lock.editor === "webdav" && lock.userId === userId) return "mine";
    throw new HttpError(423, "locked", lock.userName ? msg("files:errors.editLocked", { name: lock.userName }) : msg("files:errors.editLockedUnknown"));
  }

  /** Checks before any byte is stored: the same as the upload route's (upload right, review gate, naming standard). */
  async function preflightNew(p: Place, folderId: string, name: string, lang: string) {
    requireAction(p.tree, p.a, folderId, "upload");
    await assertDirectWriteAllowed(db, p.tree, folderId);
    const standard = await standardForFolder(db, p.tree, folderId);
    if (standard) {
      const r = validateName(standard, name, lang);
      if (!r.ok) throw new HttpError(403, "name_not_standard", msg("documents:errors.nameNotStandard", { errors: r.errors.join("; ") }), r);
    }
  }

  async function preflight(t: Extract<Target, { kind: "file" | "scratch" | "none" }>, lang: string) {
    if (t.kind === "file") {
      await lockOf(t.file.id, t.p.a.user.id);
      const blocker = await newVersionBlocker(db, t.p.tree, t.p.a, t.file, lang);
      if (blocker) throw forbidden(blocker);
    } else await preflightNew(t.p, t.folderId, t.name, lang);
  }

  /**
   * Stores the content as a new document or a new version through the upload route's service path:
   * attribute rules, addVersion (CDE guards, document code, required attributes, version), then
   * previews / indexing / automatic reviews and the audit entry (`via: "webdav"`).
   */
  async function commit(p: Place, folderId: string, name: string, obj: StoredObject, lang: string) {
    const { a, tree } = p;
    const perm = tree.permission(a.principal, folderId);
    const defs = await effectiveDefinitions(db, tree, folderId);
    const [same] = await db
      .select({ id: files.id, attributes: files.attributes })
      .from(files)
      .where(and(eq(files.folderId, folderId), eq(files.name, name), isNull(files.deletedAt)));
    const freeErrors = freeAttributeErrors(a.project, defs, {}, same?.attributes ?? null, lang);
    if (freeErrors.length) throw forbidden(freeErrors.map((e) => e.message).join(" "));
    const mine = same ? (await lockOf(same.id, a.user.id)) === "mine" : false;
    const r = await addVersion(db, a, folderId, name, obj, null, {}, can(perm.level, "edit"), defs, { lang, ignoreEditLock: mine });
    await afterVersionAdded(db, jobs, a, r, { via: "webdav" });
    scratch.clearSetAside(a.user.id, r.file.id);
    return r;
  }

  /** Streams the request body to storage; more than the upload limit is 413. */
  async function receive(req: FastifyRequest, projectId: string): Promise<StoredObject> {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) throw davError(413, "dav_too_large", msg("webdav:errors.tooLarge"));
    let seen = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        if (seen > maxBytes) cb(davError(413, "dav_too_large", msg("webdav:errors.tooLarge")));
        else cb(null, chunk);
      },
    });
    const body = pipeline(req.raw as Readable, limiter, () => undefined);
    try {
      return await storage.put(body, `projects/${projectId}/files`);
    } catch (err) {
      if (seen > maxBytes) throw davError(413, "dav_too_large", msg("webdav:errors.tooLarge"));
      throw err;
    }
  }

  const ctxOf = (req: FastifyRequest): WriteContext => ({ lang: requestLanguage(req), client: clientInfo(req), log: (m, e) => req.log.error(e, m) });

  // ---- Reading ------------------------------------------------------------------------------------

  const options = async (_req: FastifyRequest, reply: FastifyReply) => {
    await guard();
    const write = await webdavWriteEnabled(db);
    return reply
      .header("DAV", write ? "1, 2" : "1")
      .header("Allow", write ? "OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, LOCK, UNLOCK" : "OPTIONS, PROPFIND, GET, HEAD")
      .header("MS-Author-Via", "DAV")
      .code(200)
      .send();
  };

  const propfind = async (req: FastifyRequest, reply: FastifyReply) => {
    await guard();
    const write = await webdavWriteEnabled(db);
    void reply.header("DAV", write ? "1, 2" : "1");
    const depth = String(req.headers.depth ?? "1");
    if (depth !== "0" && depth !== "1") throw new HttpError(403, "propfind_finite_depth", msg("webdav:errors.depth"));
    const segments = davSegments(req.url);
    const target = await resolve(req, segments);
    const out: string[] = [];
    if (target.kind === "root") {
      out.push(davEntry(`${DAV_PREFIX}/`, { collection: true, name: "SiteKeep", lockable: write }));
      if (depth === "1") for (const p of await readableProjects(db, req.user!)) out.push(davEntry(hrefOf([p.code], true), { collection: true, name: p.code, created: p.createdAt, lockable: write }));
      return sendDav(reply, multistatus(out));
    }
    if (target.kind === "none" || (target.kind === "file" && !target.shown)) throw notFound(msg("webdav:entities.path"));
    if (target.kind === "file") {
      const { file, version } = target;
      out.push(davEntry(hrefOf(segments, false), { collection: false, name: file.name, size: version.size, modified: version.uploadedAt, created: file.createdAt, etag: version.id, lockable: write }));
      return sendDav(reply, multistatus(out));
    }
    if (target.kind === "scratch") {
      const e = target.entry;
      out.push(davEntry(hrefOf(segments, false), { collection: false, name: e.name, size: e.size, modified: e.modified, created: e.created, etag: e.sha256 ?? `empty-${e.created.getTime()}`, lockable: write }));
      return sendDav(reply, multistatus(out));
    }
    const { p, folderId } = target;
    const { a, tree } = p;
    out.push(davEntry(hrefOf(segments, true), { collection: true, name: target.name, lockable: write }));
    if (depth === "1") {
      for (const f of tree.children.get(folderId) ?? [])
        if (tree.visible(a.principal, f.id)) out.push(davEntry(hrefOf([...segments, f.name], true), { collection: true, name: f.name, created: f.createdAt ?? undefined, lockable: write }));
      const names = new Set<string>();
      if (tree.permission(a.principal, folderId).level !== "none")
        for (const { file, version } of await currentFiles(db, folderId)) {
          if (!fileVisibleTo(tree, a, file) || scratch.isSetAside(a.user.id, file.id)) continue;
          names.add(file.name);
          out.push(davEntry(hrefOf([...segments, file.name], false), { collection: false, name: file.name, size: version.size, modified: version.uploadedAt, created: file.createdAt, etag: version.id, lockable: write }));
        }
      for (const e of scratch.list(a.user.id, folderId))
        if (!names.has(e.name)) out.push(davEntry(hrefOf([...segments, e.name], false), { collection: false, name: e.name, size: e.size, modified: e.modified, created: e.created, etag: e.sha256 ?? `empty-${e.created.getTime()}`, lockable: write }));
    }
    return sendDav(reply, multistatus(out));
  };

  const get = async (req: FastifyRequest, reply: FastifyReply) => {
    await guard();
    const segments = davSegments(req.url);
    const target = await resolve(req, segments);
    if (target.kind === "root" || target.kind === "folder") {
      if (req.method === "HEAD") return reply.code(200).send();
      throw new HttpError(405, "dav_collection", msg("webdav:errors.collection"));
    }
    if (target.kind === "scratch") {
      const e = target.entry;
      reply.header("Content-Length", String(e.size)).header("Content-Type", "application/octet-stream").header("Last-Modified", e.modified.toUTCString());
      if (req.method === "HEAD" || !e.key) return reply.code(200).send(req.method === "HEAD" ? undefined : "");
      return reply.send(storage.get(e.key));
    }
    if (target.kind === "none" || !target.shown) throw notFound(msg("webdav:entities.path"));
    const { p, file, version } = target;
    const { a, tree } = p;
    // The app's download rule: download right (or own upload), security class (#279).
    requireDownload(tree, a, file);
    reply.header("ETag", `"${version.id}"`).header("Last-Modified", version.uploadedAt.toUTCString()).header("Content-Type", "application/octet-stream");
    if (req.method === "HEAD") return reply.header("Content-Length", String(version.size)).code(200).send();
    const mark = watermarkText(tree, a, file);
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "file.downloaded",
      targetType: "file",
      targetId: file.id,
      details: { version: version.version, via: "webdav", securityClass: tree.fileClassCode(file), ...(mark ? { watermark: true } : {}) },
    });
    await logClassAccess(db, tree, a, file, "download", { version: version.version, via: "webdav" });
    // A PDF of a watermarked class is stamped, as in the app (fail closed).
    if (mark && splitExtension(file.name).extension.toLowerCase() === "pdf") {
      const stamped = await watermarkPdf(storage.get(version.storageKey), mark).catch(() => null);
      if (!stamped) throw new HttpError(422, "watermark_failed", msg("documents:securityClass.watermarkFailed"));
      return reply.header("Content-Length", String(stamped.byteLength)).send(Buffer.from(stamped));
    }
    return reply.header("Content-Length", String(version.size)).send(storage.get(version.storageKey));
  };

  // ---- Writing ------------------------------------------------------------------------------------

  const put = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const lang = requestLanguage(req);
    const t = await resolve(req, davSegments(req.url), true);
    if (t.kind === "root" || t.kind === "folder") throw new HttpError(405, "dav_collection", msg("webdav:errors.collection"));
    const { a } = t.p;
    projectWritable(a);
    // Temporary and system files of the client: kept aside for this user, never a document.
    if (t.kind !== "file" && isScratchName(t.name)) {
      requireAction(t.p.tree, a, t.folderId, "upload");
      const obj = await receive(req, a.project.id);
      if (!obj.size) await storage.remove(obj.key).catch(() => undefined);
      await scratch.put({ userId: a.user.id, projectId: a.project.id, folderId: t.folderId, name: t.name, key: obj.size ? obj.key : null, size: obj.size, sha256: obj.size ? obj.sha256 : null, ownsObject: true });
      return reply.code(t.kind === "scratch" ? 204 : 201).send();
    }
    await preflight(t, lang);
    const obj = await receive(req, a.project.id);
    if (!obj.size) {
      await storage.remove(obj.key).catch(() => undefined);
      // Explorer and Finder create an empty file before they write it: no document for an empty body.
      if (t.kind !== "file")
        await scratch.put({ userId: a.user.id, projectId: a.project.id, folderId: t.folderId, name: t.name, key: null, size: 0, sha256: null, ownsObject: true });
      return reply.code(t.kind === "none" ? 201 : 204).send();
    }
    if (t.kind === "file" && obj.sha256 === t.version.sha256) {
      // The same content again: no new version.
      await storage.remove(obj.key).catch(() => undefined);
      scratch.clearSetAside(a.user.id, t.file.id);
      return reply.code(204).header("ETag", `"${t.version.id}"`).send();
    }
    let r: Awaited<ReturnType<typeof commit>>;
    try {
      r = await commit(t.p, t.folderId, t.name, obj, lang);
    } catch (err) {
      await storage.remove(obj.key).catch(() => undefined);
      throw davWriteError(err);
    }
    if (t.kind === "scratch") await scratch.remove(a.user.id, t.folderId, t.name);
    return reply.code(r.version.version === 1 ? 201 : 204).header("ETag", `"${r.version.id}"`).send();
  };

  const mkcol = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const segments = davSegments(req.url);
    if (segments.length < 2) throw davError(403, "dav_not_here", msg("webdav:errors.notHere"));
    const t = await resolve(req, segments, true);
    if (t.kind === "root" || t.kind === "folder" || t.kind === "file" || t.kind === "scratch") throw davError(405, "dav_exists", msg("webdav:errors.exists"));
    if (typeof req.body === "string" && req.body.length) throw davError(415, "dav_mkcol_body", msg("webdav:errors.mkcolBody"));
    projectWritable(t.p.a);
    if (isScratchName(t.name)) throw davError(403, "dav_invalid_name", msg("webdav:errors.invalidName"));
    try {
      await createFolder(db, t.p.a, folderCreateSchema.parse({ parentId: t.folderId, name: t.name }));
    } catch (err) {
      throw davWriteError(err);
    }
    return reply.code(201).send();
  };

  const remove = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const segments = davSegments(req.url);
    const t = await resolve(req, segments);
    if (t.kind === "root" || (t.kind === "folder" && segments.length < 2)) throw davError(403, "dav_not_here", msg("webdav:errors.notHere"));
    if (t.kind === "none" || (t.kind === "file" && !t.shown)) throw notFound(msg("webdav:entities.path"));
    projectWritable(t.p.a);
    if (t.kind === "scratch") {
      await scratch.remove(t.p.a.user.id, t.folderId, t.name);
      return reply.code(204).send();
    }
    try {
      if (t.kind === "file") {
        const mine = (await lockOf(t.file.id, t.p.a.user.id)) === "mine";
        await deleteFile(db, t.p.a, t.p.tree, t.file, { via: "webdav" });
        if (mine) await db.delete(wopiLocks).where(eq(wopiLocks.fileId, t.file.id));
      } else await deleteFolder(db, t.p.a, t.folderId);
    } catch (err) {
      throw davWriteError(err);
    }
    return reply.code(204).send();
  };

  /** Destination of MOVE / COPY: a path in the same project (another project is 403, another server 502). */
  function destinationOf(req: FastifyRequest, source: string[]): string[] {
    const raw = String(req.headers.destination ?? "");
    if (!raw) throw davError(400, "dav_no_destination", msg("webdav:errors.destination"));
    let path: string;
    try {
      path = new URL(raw, "http://dav.invalid").pathname;
    } catch {
      throw davError(400, "dav_no_destination", msg("webdav:errors.destination"));
    }
    if (!path.startsWith(`${DAV_PREFIX}/`)) throw davError(502, "dav_other_server", msg("webdav:errors.destination"));
    const segments = davSegments(path);
    if (segments.length < 2 || segments[0] !== source[0]) throw davError(403, "dav_other_project", msg("webdav:errors.otherProject"));
    return segments;
  }

  const moveOrCopy = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const isMove = req.method === "MOVE";
    const ctx = ctxOf(req);
    const srcSegs = davSegments(req.url);
    if (srcSegs.length < 2) throw davError(403, "dav_not_here", msg("webdav:errors.notHere"));
    const dstSegs = destinationOf(req, srcSegs);
    if (dstSegs.join("/") === srcSegs.join("/")) throw davError(403, "dav_same_path", msg("webdav:errors.samePath"));
    const overwrite = String(req.headers.overwrite ?? "T").toUpperCase() !== "F";
    const src = await resolve(req, srcSegs);
    const dst = await resolve(req, dstSegs, true);
    if (src.kind === "root" || dst.kind === "root") throw davError(403, "dav_not_here", msg("webdav:errors.notHere"));
    if (src.kind === "none" || (src.kind === "file" && !src.shown)) throw notFound(msg("webdav:entities.path"));
    const { a, tree } = src.p;
    projectWritable(a);
    const uid = a.user.id;
    const dstJunk = (dst.kind === "none" || dst.kind === "scratch") && isScratchName(dst.name);
    const existed = dst.kind !== "none";
    const done = () => reply.code(existed ? 204 : 201).send();
    // A document the user set aside a moment ago (Word / Excel safe save) may be replaced whatever Overwrite says.
    const dstSetAside = dst.kind === "file" && !dst.shown && scratch.isSetAside(uid, dst.file.id);
    if (existed && !overwrite && !dstSetAside) throw davError(412, "dav_exists", msg("webdav:errors.exists"));

    try {
      // 1. From a temporary file.
      if (src.kind === "scratch") {
        const e = src.entry;
        if (dst.kind === "folder") throw davError(403, "dav_replace_folder", msg("webdav:errors.replaceFolder"));
        if (dstJunk) {
          await scratch.put({ ...e, folderId: dst.folderId, name: dst.name, ownsObject: isMove ? e.ownsObject : false, created: e.created });
          if (isMove) scratch.take(uid, src.folderId, src.name);
          return done();
        }
        // Into a document name: the content becomes a new document or a new version of it.
        await preflight(dst, ctx.lang);
        if (!e.key) {
          if (dst.kind !== "file") await scratch.put({ userId: uid, projectId: a.project.id, folderId: dst.folderId, name: dst.name, key: null, size: 0, sha256: null, ownsObject: true });
        } else if (dst.kind === "file" && e.sha256 === dst.version.sha256) {
          scratch.clearSetAside(uid, dst.file.id);
        } else {
          await commit(dst.p, dst.folderId, dst.name, { key: e.key, size: e.size, sha256: e.sha256! }, ctx.lang);
          e.ownsObject = false; // the content now belongs to the version
          if (dst.kind === "scratch") await scratch.remove(uid, dst.folderId, dst.name);
        }
        if (isMove) await scratch.remove(uid, src.folderId, src.name);
        return done();
      }

      // 2. A document.
      if (src.kind === "file") {
        const { file, version } = src;
        if (dstJunk) {
          if (isMove) {
            // Safe save: the document is only set aside for this user; its content stays under the temporary name.
            await lockOf(file.id, uid);
            const blocker = await newVersionBlocker(db, tree, a, file, ctx.lang);
            if (blocker) throw forbidden(blocker);
            scratch.setAsideFile(uid, file.id);
          } else requireDownload(tree, a, file);
          await scratch.put({ userId: uid, projectId: a.project.id, folderId: dst.folderId, name: dst.name, key: version.storageKey, size: version.size, sha256: version.sha256, ownsObject: false });
          return done();
        }
        if (dst.kind === "folder" || dst.kind === "file") throw davError(403, "dav_replace", msg("webdav:errors.replace"));
        if (isMove) {
          await lockOf(file.id, uid);
          await updateFile(deps, a, tree, file, { ...(dst.name !== file.name ? { name: dst.name } : {}), ...(dst.folderId !== file.folderId ? { folderId: dst.folderId } : {}) }, ctx);
        } else await copyFile(deps, a, tree, file, { folderId: dst.folderId, name: dst.name }, ctx);
        if (dst.kind === "scratch") await scratch.remove(uid, dst.folderId, dst.name);
        return done();
      }

      // 3. A folder: rename / move (COPY of folders is not offered).
      if (!isMove) throw davError(403, "dav_copy_folder", msg("webdav:errors.copyFolder"));
      if (srcSegs.length < 2 || dstSegs.length < 2) throw davError(403, "dav_not_here", msg("webdav:errors.notHere"));
      if (dst.kind === "folder" || dst.kind === "file") throw davError(403, "dav_replace", msg("webdav:errors.replace"));
      const folder = tree.get(src.folderId);
      await updateFolder(db, a, folder.id, folderUpdateSchema.parse({ ...(dst.name !== folder.name ? { name: dst.name } : {}), ...(dst.folderId !== folder.parentId ? { parentId: dst.folderId } : {}) }));
      if (dst.kind === "scratch") await scratch.remove(uid, dst.folderId, dst.name);
      return done();
    } catch (err) {
      throw davWriteError(err);
    }
  };

  const lock = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const segments = davSegments(req.url);
    const t = await resolve(req, segments, true);
    const body = await bodyText(req);
    const seconds = lockSeconds(req.headers.timeout);
    const [ifToken] = lockTokens(req.headers.if);
    const refresh = !body.trim() && !!ifToken;
    const owner = lockOwner(body);
    const href = hrefOf(segments, t.kind === "root" || t.kind === "folder");
    const answer = (token: string, status: number, depth = "0") =>
      reply.code(status).header("Lock-Token", `<${token}>`).header("content-type", 'application/xml; charset="utf-8"').send(lockAnswer(href, token, seconds, owner, depth));
    // Folders: a lock is granted (Explorer asks for one) but nothing is held; each save is checked on its own.
    if (t.kind === "root" || t.kind === "folder") return answer(refresh ? ifToken! : newLockToken(), 200, String(req.headers.depth ?? "infinity") === "0" ? "0" : "infinity");
    const { a } = t.p;
    projectWritable(a);
    if (t.kind === "file") {
      const expiresAt = new Date(Date.now() + seconds * 1000);
      if (refresh) {
        const [row] = await db
          .update(wopiLocks)
          .set({ expiresAt })
          .where(and(eq(wopiLocks.fileId, t.file.id), eq(wopiLocks.lockId, ifToken!)))
          .returning();
        if (!row) throw davError(412, "dav_lock_gone", msg("webdav:errors.lockGone"));
        return answer(ifToken!, 200);
      }
      // Only someone who may save a new version can lock (Office then opens the file read-only).
      await lockOf(t.file.id, a.user.id);
      const blocker = await newVersionBlocker(db, t.p.tree, a, t.file, requestLanguage(req));
      if (blocker) throw forbidden(blocker);
      const token = newLockToken();
      await db
        .insert(wopiLocks)
        .values({ fileId: t.file.id, lockId: token, userId: a.user.id, editor: "webdav", expiresAt })
        .onConflictDoUpdate({ target: wopiLocks.fileId, set: { lockId: token, userId: a.user.id, editor: "webdav", createdAt: new Date(), expiresAt, refreshedBy: null } });
      await audit(db, { projectId: a.project.id, userId: a.user.id, action: "file.locked", targetType: "file", targetId: t.file.id, details: { name: t.file.name, via: "webdav", seconds } });
      return answer(token, 200);
    }
    // A temporary file or a new name: an empty placeholder (RFC 4918 lock on an unmapped URL), nothing held.
    if (refresh) return answer(ifToken!, 200);
    if (t.kind === "none") {
      if (!isScratchName(t.name)) await preflightNew(t.p, t.folderId, t.name, requestLanguage(req));
      else requireAction(t.p.tree, a, t.folderId, "upload");
      await scratch.put({ userId: a.user.id, projectId: a.project.id, folderId: t.folderId, name: t.name, key: null, size: 0, sha256: null, ownsObject: true });
      return answer(newLockToken(), 201);
    }
    return answer(newLockToken(), 200);
  };

  const unlock = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const [token] = lockTokens(req.headers["lock-token"]);
    if (!token) throw davError(400, "dav_no_lock_token", msg("webdav:errors.lockToken"));
    const t = await resolve(req, davSegments(req.url));
    if (t.kind === "file") {
      const removed = await db
        .delete(wopiLocks)
        .where(and(eq(wopiLocks.fileId, t.file.id), eq(wopiLocks.lockId, token)))
        .returning();
      if (removed.length)
        await audit(db, { projectId: t.p.a.project.id, userId: t.p.a.user.id, action: "file.unlocked", targetType: "file", targetId: t.file.id, details: { name: t.file.name, via: "webdav" } });
    }
    return reply.code(204).send();
  };

  /** Properties are not stored (Windows sets its file times after a save): every one is answered 200 OK. */
  const proppatch = async (req: FastifyRequest, reply: FastifyReply) => {
    await writeGuard();
    const segments = davSegments(req.url);
    const t = await resolve(req, segments);
    if (t.kind === "none" || (t.kind === "file" && !t.shown)) throw notFound(msg("webdav:entities.path"));
    const names = proppatchProps(await bodyText(req));
    const href = hrefOf(segments, t.kind === "root" || t.kind === "folder");
    return sendDav(reply, multistatus([`<D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop>${names.join("")}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`]));
  };

  const notAllowed = async () => {
    await guard();
    throw davError(405, "dav_method", msg("webdav:errors.method"));
  };

  const handlers: Record<string, (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>> = {
    OPTIONS: options,
    PROPFIND: propfind,
    GET: get,
    HEAD: get,
    PUT: put,
    MKCOL: mkcol,
    DELETE: remove,
    MOVE: moveOrCopy,
    COPY: moveOrCopy,
    LOCK: lock,
    UNLOCK: unlock,
    PROPPATCH: proppatch,
    POST: notAllowed,
    PATCH: notAllowed,
  };
  for (const url of ["/dav", "/dav/*"])
    for (const [method, handler] of Object.entries(handlers)) api.route({ method: method as "GET", url, handler, ...(method === "GET" ? { exposeHeadRoute: false } : {}) });
}
