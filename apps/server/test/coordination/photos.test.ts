// Fotoğraflar (#207): issue photos and image files in one list, filters, tags and who may change them.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
// 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let handle: DbHandle;
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sk-photos-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});
afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
function client(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), put: (u: string, p: unknown) => call("PUT", u, p) };
}

describe("project photos", () => {
  it("lists issue photos and image files, filters them and keeps tags", async () => {
    const adminCookie = await login("admin@7d.test");
    const admin = client(adminCookie);
    const p = await admin.post("/projects", { code: "FOT", name: "Fotoğraf" });
    const pid = p.body.id as string;
    for (const email of ["ayse@7d.test", "yabanci@7d.test"]) await admin.post("/users", { email, name: email, password: PW });
    await admin.post(`/projects/${pid}/members`, { email: "ayse@7d.test" });
    const ayse = client(await login("ayse@7d.test"));
    const outsider = client(await login("yabanci@7d.test"));

    // An issue with a photo, linked to a location.
    const loc = await admin.post(`/projects/${pid}/locations`, { name: "Blok A", type: "Bina" });
    expect(loc.status, JSON.stringify(loc.body)).toBe(200);
    const issue = await admin.post(`/projects/${pid}/issues`, { title: "Çatlak" });
    expect(issue.status, JSON.stringify(issue.body)).toBe(200);
    const link = await admin.put(`/projects/${pid}/location-links`, { kind: "issue", targetId: issue.body.id, locationId: loc.body.id });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const ph = await admin.post(`/projects/${pid}/issues/${issue.body.id}/photos`, { dataUrl: `data:image/png;base64,${PNG}` });
    expect(ph.status, JSON.stringify(ph.body)).toBe(200);

    // An image file and a non-image file in the root folder.
    for (const [name, data] of [["saha.jpg", Buffer.from(PNG, "base64")], ["not.txt", Buffer.from("x")]] as const) {
      const form = new FormData();
      form.append("file", new Blob([data]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${pid}/folders/${p.body.rootFolderId}/files`,
        headers: { cookie: adminCookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    const all = await admin.get(`/projects/${pid}/photos`);
    expect(all.status).toBe(200);
    expect(all.body.items.map((x: { source: string; title: string }) => [x.source, x.title]).sort()).toEqual([
      ["file", "saha.jpg"],
      ["issue", `#${issue.body.number} Çatlak`],
    ]);
    const issuePhoto = all.body.items.find((x: { source: string }) => x.source === "issue");
    expect(issuePhoto).toMatchObject({ locationName: "Blok A", canTag: true, link: `/projects/${pid}/issues/${issue.body.id}` });
    expect((await admin.get(`/projects/${pid}/photos?source=file`)).body.items).toHaveLength(1);
    expect((await admin.get(`/projects/${pid}/photos?location=${loc.body.id}`)).body.items).toHaveLength(1);
    expect((await admin.get(`/projects/${pid}/photos?from=2000-01-01&to=2000-12-31`)).body.items).toHaveLength(0);

    // Tags: normalised, filterable, audited; only who may change the record.
    const tagged = await admin.put(`/projects/${pid}/photos/tags`, { key: issuePhoto.key, tags: ["  kalıp  hasarı ", "kalıp hasarı", "Beton"] });
    expect(tagged.status, JSON.stringify(tagged.body)).toBe(200);
    expect(tagged.body.tags).toEqual(["kalıp hasarı", "Beton"]);
    const byTag = await admin.get(`/projects/${pid}/photos?tag=${encodeURIComponent("Beton")}`);
    expect(byTag.body.items.map((x: { key: string }) => x.key)).toEqual([issuePhoto.key]);
    expect(byTag.body.tags).toEqual(["Beton", "kalıp hasarı"]);
    expect((await ayse.put(`/projects/${pid}/photos/tags`, { key: issuePhoto.key, tags: ["x"] })).status).toBe(403);
    expect((await ayse.get(`/projects/${pid}/photos`)).body.items.find((x: { key: string }) => x.key === issuePhoto.key).canTag).toBe(false);
    expect((await admin.put(`/projects/${pid}/photos/tags`, { key: "issue:nope", tags: [] })).status).toBe(400);
    expect((await outsider.get(`/projects/${pid}/photos`)).status).toBe(404);
    const audits = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "photo.tags_changed"), eq(auditLog.projectId, pid)));
    expect(audits).toHaveLength(1);
  });
});
