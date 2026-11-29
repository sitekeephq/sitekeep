/**
 * Data Connector (#207 P3, docs/integrations/DATA_CONNECTOR.md): a read-only OData v4 feed for Power BI,
 * Excel and other BI tools, under /api/v1/odata.
 *
 * - Off by default: a system administrator turns it on in Gizlilik Merkezi → Dış Bağlantılar ("odata").
 *   Off, every OData URL answers 404. The kill switch suspends API keys, so the feed stops with it.
 * - Authentication: an API key as `Authorization: Bearer sitekeep_…`, or Basic auth with the key as the
 *   password (Power BI "Basic"; the user name is ignored). A browser session works too.
 * - Scoping: exactly what the key's user may read in the app — projects they are a member of (all for system
 *   administrators), the key's project limit, documents only in folders they can view, never deleted files.
 * - Every request is audited (`odata.read`: entity set, rows, page).
 * Entity sets: Projects, Documents (current version of each file), Issues.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { can } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { FolderTree, tokenAllowsProject, projectAccess } from "../core/security/access.js";
import { audit } from "../core/platform/audit.js";
import { badRequest, notFound } from "../core/platform/http.js";
import type { Db } from "../db/index.js";
import { fileVersions, files, issues, projectMembers, projects, users } from "../db/schema.js";
import { getSetting, putSetting } from "../ai/settings.js";
import { msg } from "../i18n/index.js";
import { folderDisplayPath } from "../modules/documents/path.js";

export const ODATA_SETTING = "integrations.odata";
const MAX_TOP = 5000;
const DEFAULT_TOP = 1000;

export async function odataEnabled(db: Db): Promise<boolean> {
  return (await getSetting<{ enabled?: boolean }>(db, ODATA_SETTING, {})).enabled === true;
}

export async function setOdataEnabled(db: Db, enabled: boolean, userId: string): Promise<void> {
  await putSetting(db, ODATA_SETTING, { enabled }, userId);
}

type Prop = { name: string; type: "Edm.String" | "Edm.Int32" | "Edm.Int64" | "Edm.DateTimeOffset" | "Edm.Date" | "Edm.Guid" | "Edm.Boolean"; nullable?: boolean };
type Row = Record<string, string | number | boolean | null>;

const SETS: Record<string, { type: string; key: string; props: Prop[] }> = {
  Projects: {
    type: "Project",
    key: "Id",
    props: [
      { name: "Id", type: "Edm.Guid" },
      { name: "Code", type: "Edm.String" },
      { name: "Name", type: "Edm.String" },
      { name: "Description", type: "Edm.String", nullable: true },
      { name: "CreatedAt", type: "Edm.DateTimeOffset" },
      { name: "ClosedAt", type: "Edm.DateTimeOffset", nullable: true },
    ],
  },
  Documents: {
    type: "Document",
    key: "Id",
    props: [
      { name: "Id", type: "Edm.Guid" },
      { name: "ProjectId", type: "Edm.Guid" },
      { name: "ProjectCode", type: "Edm.String" },
      { name: "Name", type: "Edm.String" },
      { name: "DocumentCode", type: "Edm.String", nullable: true },
      { name: "FolderPath", type: "Edm.String" },
      { name: "Version", type: "Edm.Int32" },
      { name: "Revision", type: "Edm.String", nullable: true },
      { name: "Suitability", type: "Edm.String", nullable: true },
      { name: "CdeStatus", type: "Edm.String", nullable: true },
      { name: "SizeBytes", type: "Edm.Int64" },
      { name: "UploadedAt", type: "Edm.DateTimeOffset" },
      { name: "UploadedBy", type: "Edm.String", nullable: true },
    ],
  },
  Issues: {
    type: "Issue",
    key: "Id",
    props: [
      { name: "Id", type: "Edm.Guid" },
      { name: "ProjectId", type: "Edm.Guid" },
      { name: "ProjectCode", type: "Edm.String" },
      { name: "Number", type: "Edm.Int32" },
      { name: "Title", type: "Edm.String" },
      { name: "Status", type: "Edm.String" },
      { name: "Priority", type: "Edm.String" },
      { name: "Type", type: "Edm.String", nullable: true },
      { name: "Assignee", type: "Edm.String", nullable: true },
      { name: "DueDate", type: "Edm.Date", nullable: true },
      { name: "CreatedAt", type: "Edm.DateTimeOffset" },
      { name: "UpdatedAt", type: "Edm.DateTimeOffset" },
    ],
  },
};

const NS = "SiteKeep";

export function metadataXml(): string {
  const types = Object.values(SETS)
    .map(
      (s) =>
        `<EntityType Name="${s.type}"><Key><PropertyRef Name="${s.key}"/></Key>${s.props
          .map((p) => `<Property Name="${p.name}" Type="${p.type}" Nullable="${p.nullable ? "true" : "false"}"/>`)
          .join("")}</EntityType>`,
    )
    .join("");
  const sets = Object.entries(SETS)
    .map(([name, s]) => `<EntitySet Name="${name}" EntityType="${NS}.${s.type}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="${NS}" xmlns="http://docs.oasis-open.org/odata/ns/edm">${types}<EntityContainer Name="Container">${sets}</EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
}

/** `$filter`: `Prop eq 'value'` / `Prop eq 12` / `Prop ne …` joined with `and` — enough for slicing by project or status. */
export function parseFilter(filter: string | undefined, props: Prop[]): ((r: Row) => boolean) | null {
  if (!filter?.trim()) return null;
  const parts = filter.split(/\s+and\s+/i);
  const tests = parts.map((part) => {
    const m = /^\s*([A-Za-z]+)\s+(eq|ne)\s+(?:'((?:[^']|'')*)'|(-?\d+(?:\.\d+)?)|(true|false|null))\s*$/.exec(part);
    if (!m) throw badRequest(msg("odata:errors.filter"));
    const prop = props.find((p) => p.name === m[1]);
    if (!prop) throw badRequest(msg("odata:errors.unknownProperty", { name: m[1]! }));
    const value: string | number | boolean | null =
      m[3] !== undefined ? m[3].replace(/''/g, "'") : m[4] !== undefined ? Number(m[4]) : m[5] === "null" ? null : m[5] === "true";
    const neg = m[2]!.toLowerCase() === "ne";
    return (r: Row) => (String(r[prop.name] ?? "null").toLowerCase() === String(value ?? "null").toLowerCase()) !== neg;
  });
  return (r) => tests.every((t) => t(r));
}

function intParam(v: unknown, fallback: number, max: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw badRequest(msg("odata:errors.paging"));
  return Math.min(n, max);
}

/** Projects the caller may read through the feed (members; all for system administrators), within the key's limit. */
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

async function rowsOf(db: Db, req: FastifyRequest, set: string, projectFilter: string | null): Promise<Row[]> {
  const user = req.user!;
  const list = (await readableProjects(db, user)).filter((p) => !projectFilter || p.id === projectFilter);
  if (set === "Projects")
    return list.map((p) => ({ Id: p.id, Code: p.code, Name: p.name, Description: p.description, CreatedAt: p.createdAt.toISOString(), ClosedAt: p.closedAt?.toISOString() ?? null }));
  const out: Row[] = [];
  for (const p of list) {
    if (set === "Documents") {
      const a = await projectAccess(db, p.id, user);
      const tree = await FolderTree.load(db, p.id);
      const rows = await db
        .select({ f: files, v: fileVersions, by: users.name })
        .from(files)
        .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.version, files.currentVersion)))
        .leftJoin(users, eq(users.id, fileVersions.uploadedBy))
        .where(and(eq(files.projectId, p.id), isNull(files.deletedAt)))
        .orderBy(asc(files.name));
      for (const { f, v, by } of rows) {
        if (!tree.byId.has(f.folderId) || !can(tree.permission(a.principal, f.folderId).level, "view")) continue;
        if (tree.fileRestricted(a.principal, f, "hideFromOthers")) continue; // security class (#279)
        out.push({
          Id: f.id,
          ProjectId: p.id,
          ProjectCode: p.code,
          Name: f.name,
          DocumentCode: f.documentCode,
          FolderPath: folderDisplayPath(tree, f.folderId),
          Version: v.version,
          Revision: v.revisionCode,
          Suitability: v.suitabilityCode,
          CdeStatus: f.cdeStatus ?? null,
          SizeBytes: v.size,
          UploadedAt: v.uploadedAt.toISOString(),
          UploadedBy: by ?? null,
        });
      }
    } else {
      await projectAccess(db, p.id, user);
      const rows = await db
        .select({ i: issues, assignee: users.name })
        .from(issues)
        .leftJoin(users, eq(users.id, issues.assigneeUserId))
        .where(eq(issues.projectId, p.id))
        .orderBy(asc(issues.number));
      for (const { i, assignee } of rows)
        out.push({
          Id: i.id,
          ProjectId: p.id,
          ProjectCode: p.code,
          Number: i.number,
          Title: i.title,
          Status: i.status,
          Priority: i.priority,
          Type: i.type ?? null,
          Assignee: assignee ?? null,
          DueDate: i.dueDate ?? null,
          CreatedAt: i.createdAt.toISOString(),
          UpdatedAt: i.updatedAt.toISOString(),
        });
    }
  }
  return out;
}

function base(req: FastifyRequest): string {
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.headers.host}/api/v1/odata`;
}

async function guard(db: Db): Promise<void> {
  // Off: the feed does not exist (no hint that it could be turned on).
  if (!(await odataEnabled(db))) throw notFound(msg("odata:entities.feed"));
}

function send(reply: FastifyReply, body: unknown) {
  return reply.header("OData-Version", "4.0").header("content-type", "application/json; odata.metadata=minimal; charset=utf-8").send(body);
}

export async function odataRoutes(api: FastifyInstance, { db }: AppDeps) {
  // Unauthenticated feed requests get a Basic challenge, so Power BI and Excel ask for the key.
  api.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode === 401 && req.url.startsWith("/api/v1/odata")) void reply.header("WWW-Authenticate", 'Basic realm="SiteKeep OData", charset="UTF-8"');
    return payload;
  });
  api.get("/odata", async (req, reply) => {
    await guard(db);
    const b = base(req);
    return send(reply, { "@odata.context": `${b}/$metadata`, value: Object.keys(SETS).map((name) => ({ name, kind: "EntitySet", url: name })) });
  });

  api.get("/odata/$metadata", async (req, reply) => {
    await guard(db);
    return reply.header("OData-Version", "4.0").header("content-type", "application/xml; charset=utf-8").send(metadataXml());
  });

  api.get<{ Params: { set: string }; Querystring: Record<string, string | undefined> }>("/odata/:set", async (req, reply) => {
    await guard(db);
    const set = req.params.set;
    const def = SETS[set];
    if (!def) throw notFound(msg("odata:entities.set"));
    const q = req.query;
    const top = intParam(q.$top, DEFAULT_TOP, MAX_TOP);
    const skip = intParam(q.$skip, 0, Number.MAX_SAFE_INTEGER);
    const select = q.$select
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (select?.some((s) => !def.props.some((p) => p.name === s))) throw badRequest(msg("odata:errors.unknownProperty", { name: select.find((s) => !def.props.some((p) => p.name === s))! }));
    const filter = parseFilter(q.$filter, def.props);
    // A ProjectId filter narrows the projects read (no need to walk every project).
    const projectOnly = /ProjectId\s+eq\s+'([0-9a-f-]{36})'/i.exec(q.$filter ?? "")?.[1] ?? null;
    const all = (await rowsOf(db, req, set, set === "Projects" ? null : projectOnly)).filter((r) => !filter || filter(r));
    const page = all.slice(skip, skip + top);
    const value = select ? page.map((r) => Object.fromEntries(select.map((s) => [s, r[s] ?? null]))) : page;
    await audit(db, { userId: req.user!.id, action: "odata.read", details: { set, rows: page.length, skip, total: all.length } });
    const b = base(req);
    const next = skip + top < all.length ? `${b}/${set}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(q).filter((e): e is [string, string] => !!e[1])), $skip: String(skip + top), $top: String(top) }).toString()}` : undefined;
    return send(reply, {
      "@odata.context": `${b}/$metadata#${set}${select ? `(${select.join(",")})` : ""}`,
      ...(q.$count === "true" ? { "@odata.count": all.length } : {}),
      value,
      ...(next ? { "@odata.nextLink": next } : {}),
    });
  });
}

/** The OData and WebDAV paths accept the API key as the Basic auth password (BI tools and file managers cannot send Bearer). */
export function basicAuthKey(req: FastifyRequest): string | null {
  const url = req.url;
  if (!url.startsWith("/api/v1/odata") && !url.startsWith("/api/v1/dav")) return null;
  const header = req.headers.authorization;
  if (!header?.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const key = decoded.slice(decoded.indexOf(":") + 1).trim();
    return key || null;
  } catch {
    return null;
  }
}
