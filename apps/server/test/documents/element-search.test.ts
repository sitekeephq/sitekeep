/**
 * Search in IFC properties (#191 B10): "Pset.Property = value" / contains over the element indexes
 * of the current versions of the models the caller can see; models without an index are listed as
 * skipped and never queued for indexing; the MCP tool.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { cdeToolDefinitions } from "@sitekeep/cde-tools";
import { parseElementPropertyQuery } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { jobs as jobsTable, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const IFC = readFileSync(path.join(here, "../fixtures/model-query.ifc"));
const D1 = "0MqDoor000000000000001";

let handle: DbHandle;
let app: FastifyInstance;
let queue: JobQueue;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-elsearch-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  queue = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs: queue });
  await handle.db.insert(users).values({ email: "admin@el.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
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

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    cookie,
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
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

describe("parseElementPropertyQuery", () => {
  it("reads equals and contains, with or without the property set", () => {
    expect(parseElementPropertyQuery("Pset_DoorCommon.FireRating = EI60")).toEqual({ property: "Pset_DoorCommon.FireRating", op: "=", value: "EI60" });
    expect(parseElementPropertyQuery("FireRating ~ EI")).toEqual({ property: "FireRating", op: "contains", value: "EI" });
    expect(parseElementPropertyQuery('Malzeme: "Beton C30"')).toEqual({ property: "Malzeme", op: "contains", value: "Beton C30" });
    expect(parseElementPropertyQuery("kolon")).toBeNull();
    expect(parseElementPropertyQuery("= EI60")).toBeNull();
    expect(parseElementPropertyQuery("12 = 3")).toBeNull();
  });
});

describe("Search in IFC properties", () => {
  let admin: ReturnType<typeof api>, member: ReturnType<typeof api>;
  let pid = "", open = "", closed = "";
  const P = () => `/projects/${pid}`;
  const search = async (who: ReturnType<typeof api>, qs: Record<string, string>) => {
    const r = await who.get(`${P()}/search/elements?${new URLSearchParams(qs)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };

  it("finds elements by a property value in the models the caller can see", async () => {
    admin = api(await login("admin@el.test"));
    const memberId = (await admin.post("/users", { email: "uye@el.test", name: "Üye", password: PW })).body.id;
    const p = await admin.post("/projects", { code: "EL", name: "Modeller" });
    pid = p.body.id;
    await admin.post(`${P()}/members`, { email: "uye@el.test" });
    open = (await admin.post(`${P()}/folders`, { parentId: p.body.rootFolderId, name: "Açık" })).body.id;
    closed = (await admin.post(`${P()}/folders`, { parentId: p.body.rootFolderId, name: "Kapalı" })).body.id;
    await admin.put(`${P()}/folders/${open}/permissions`, { entries: [{ subjectType: "user", subjectId: memberId, level: "view" }] });
    expect((await admin.upload(`${P()}/folders/${open}/files`, "Mimari.ifc", IFC)).results[0].fileId).toBeTruthy();
    expect((await admin.upload(`${P()}/folders/${closed}/files`, "Gizli.ifc", IFC)).results[0].fileId).toBeTruthy();
    await queue.drain();
    member = api(await login("uye@el.test"));

    const all = await search(admin, { q: "Pset_DoorCommon.FireRating = EI30" });
    expect(all).toMatchObject({ total: 2, models: 2, truncated: false, skipped: [] });
    expect(all.results.map((r: { fileName: string }) => r.fileName).sort()).toEqual(["Gizli.ifc", "Mimari.ifc"]);
    expect(all.results[0]).toMatchObject({ guid: D1, cls: "IfcDoor", name: "Kapi-01", storey: "Zemin Kat", property: "Pset_DoorCommon.FireRating", value: "EI30" });

    // Permission scoping: the member sees the open folder's model only.
    const mine = await search(member, { q: "FireRating ~ ei" });
    expect(mine.models).toBe(1);
    expect(mine.results.map((r: { fileName: string; value: string }) => `${r.fileName}:${r.value}`).sort()).toEqual(["Mimari.ifc:EI30", "Mimari.ifc:EI60"]);
    // The structured form and limits.
    const one = await search(admin, { property: "FireRating", op: "contains", value: "EI", limit: "1" });
    expect(one).toMatchObject({ total: 4, truncated: true });
    expect(one.results).toHaveLength(1);
    expect((await admin.get(`${P()}/search/elements?q=kolon`)).status).toBe(400);

    // Ctrl+K: a property query lists the elements by value (and only the caller's models).
    const palette = (await member.get(`${P()}/search/all?${new URLSearchParams({ q: "FireRating = EI60" })}`)).body;
    expect(palette.elements).toEqual([
      expect.objectContaining({ fileName: "Mimari.ifc", cls: "IfcDoor", property: "Pset_DoorCommon.FireRating", value: "EI60" }),
    ]);
  });

  it("lists models without an index as skipped and never queues indexing", async () => {
    expect((await admin.upload(`${P()}/folders/${open}/files`, "Yeni.ifc", IFC)).results[0].fileId).toBeTruthy();
    const before = (await handle.db.select().from(jobsTable)).length;
    const r = await search(admin, { q: "FireRating = EI60" });
    expect(r.skipped).toEqual([expect.objectContaining({ fileName: "Yeni.ifc", reason: "pending" })]);
    expect(r.models).toBe(2);
    expect((await handle.db.select().from(jobsTable)).length).toBe(before);
    await queue.drain();
    expect((await search(admin, { q: "FireRating = EI60" })).skipped).toEqual([]);
  });

  it("is offered as the cde_model_elements_search tool (MCP), under the caller's permissions", async () => {
    const call = async (method: string, url: string) => {
      const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie: member.cookie } });
      if (res.statusCode >= 400) throw new Error(res.body);
      return res.json();
    };
    const tool = cdeToolDefinitions(call as never).find((x) => x.name === "cde_model_elements_search")!;
    const out = (await tool.run({ projectId: pid, property: "Pset_DoorCommon.FireRating", op: "=", value: "EI30", limit: 50 })) as {
      total: number;
      results: { guid: string; model: string }[];
    };
    expect(out.total).toBe(2);
    expect(out.results.every((x) => !x.model.startsWith("Gizli"))).toBe(true);
    expect(out.results[0]).toMatchObject({ guid: D1, "Pset_DoorCommon.FireRating": "EI30" });
  });
});
