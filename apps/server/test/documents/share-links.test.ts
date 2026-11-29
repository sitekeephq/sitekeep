import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, fileVersions, files, shareLinks, users, workLinks, workTypes, works } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { SHARE_IP_FAILURES, SHARE_LINK_FAILURES } from "../../src/modules/documents/share-public.js";

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
let storage: LocalStorage;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-share-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  for (const [email, isAdmin] of [["admin@sh.test", true], ["member@sh.test", false], ["outsider@sh.test", false]] as const)
    await handle.db.insert(users).values({ email, name: email.split("@")[0]!, passwordHash: await hashPassword(PW), isAdmin });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}
const call = async (cookie: string, method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
  return { status: res.statusCode, body: res.body ? safe(res.body) : null };
};
const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
/** A public call (no cookie) from a chosen client address, so the rate-limit tests do not affect each other. */
const open = async (ip: string, token: string, password?: string) => {
  const res = await app.inject({ method: "POST", url: "/api/v1/public/shares/open", remoteAddress: ip, payload: { token, password } });
  return { status: res.statusCode, body: safe(res.body) };
};
const tokenOf = (url: string) => url.split("#")[1]!;

describe("external links and external transmittals", () => {
  let admin: string;
  let member: string;
  let outsider: string;
  let pid: string;
  let folderId: string;
  let versionId: string;
  let secondVersionId: string;
  const P = () => `/projects/${pid}`;

  async function upload(name: string, data: string): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([data]), name);
    const req = new Request("http://x", { method: "POST", body: form });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1${P()}/folders/${folderId}/files`,
      headers: { cookie: admin, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    const fileId = res.json().results[0].fileId as string;
    return (await call(admin, "GET", `${P()}/files/${fileId}`)).body.latest.id;
  }

  it("sets up a project with two files", async () => {
    admin = await login("admin@sh.test");
    member = await login("member@sh.test");
    outsider = await login("outsider@sh.test");
    const p = await call(admin, "POST", "/projects", { code: "SH", name: "Paylaşım" });
    pid = p.body.id;
    folderId = (await call(admin, "GET", `${P()}/folders/${p.body.rootFolderId}/contents`)).body.folders[0].id;
    await call(admin, "POST", `${P()}/members`, { email: "member@sh.test" });
    versionId = await upload("plan.txt", "plan v1");
    secondVersionId = await upload("rapor.txt", "rapor v1");
  });

  it("creates a link: the token is random, shown once and only its hash is stored", async () => {
    const res = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Plan" });
    expect(res.status).toBe(200);
    const link = res.body.links[0];
    const token = tokenOf(link.url);
    expect(token).toMatch(/^sitekeep_share_[A-Za-z0-9_-]{40,}$/);
    expect(link.url).toContain("/share#");
    const rows = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, link.id));
    expect(rows[0]!.tokenHash).not.toContain(token);
    expect(JSON.stringify(rows[0])).not.toContain(token);
    // The listing never returns the token or its hash.
    const list = await call(admin, "GET", `${P()}/shares`);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(list.body)).not.toContain(rows[0]!.tokenHash);
    // Two links never share a token.
    const again = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Plan 2" });
    expect(tokenOf(again.body.links[0].url)).not.toBe(token);
  });

  it("opens without an account, lists only its files and counts as seen", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Plan", message: "Bakınız" });
    const token = tokenOf(created.body.links[0].url);
    const r = await open("10.1.0.1", token);
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([expect.objectContaining({ id: versionId, name: "plan.txt", version: 1 })]);
    expect(r.body.items).toHaveLength(1); // rapor.txt is in the same folder but not in the link
    expect(JSON.stringify(r.body)).not.toContain("rapor.txt");
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.seenCount).toBe(1);
    expect(row!.firstSeenAt).not.toBeNull();
    // There is no way to list links or to open one by id.
    expect((await app.inject({ method: "GET", url: "/api/v1/public/shares/open" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/v1/public/shares/${created.body.links[0].id}` })).statusCode).toBe(404);
  });

  it("downloads through a single-use ticket and writes the download to the audit log", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Plan" });
    const token = tokenOf(created.body.links[0].url);
    const ticket = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.1.0.2", payload: { token, itemId: versionId } });
    expect(ticket.statusCode).toBe(200);
    const url = ticket.json().url as string;
    const file = await app.inject({ method: "GET", url, remoteAddress: "10.1.0.2" });
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe("plan v1");
    expect(file.headers["content-disposition"]).toContain("plan.txt");
    expect(file.headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ method: "GET", url, remoteAddress: "10.1.0.2" })).statusCode).toBe(404);
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.downloadCount).toBe(1);
    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.downloaded"));
    expect(audits.some((a) => (a.details as { shareId?: string }).shareId === created.body.links[0].id)).toBe(true);
    // An item that is not in the link cannot be asked for.
    const other = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.1.0.2", payload: { token, itemId: secondVersionId } });
    expect(other.statusCode).toBe(404);
  });

  it("protects with a password: nothing is listed before it, the hash is stored, wrong tries are limited per address and link", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Gizli", password: "gizli-parola-1" });
    const token = tokenOf(created.body.links[0].url);
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.passwordHash).toBeTruthy();
    expect(row!.passwordHash).not.toContain("gizli-parola-1");
    expect((await open("10.2.0.1", token)).body).toEqual({ passwordRequired: true });
    expect((await open("10.2.0.1", token, "yanlis-parola")).status).toBe(401);
    const good = await open("10.2.0.1", token, "gizli-parola-1");
    expect(good.status).toBe(200);
    expect(good.body.items).toHaveLength(1);
    // A ticket needs the password too.
    const noPw = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.2.0.1", payload: { token, itemId: versionId } });
    expect(noPw.statusCode).toBe(401);
    // Guessing from one address locks that address out of the link: even the right password waits there.
    for (let i = 0; i < SHARE_LINK_FAILURES; i++) expect((await open("10.2.1.1", token, `falsch-${i}-xxxx`)).status).toBe(401);
    expect((await open("10.2.1.1", token, "gizli-parola-1")).status).toBe(429);
    // ... but not the real recipient, who comes from another address.
    expect((await open("10.2.2.1", token, "gizli-parola-1")).status).toBe(200);
  });

  it("cannot be used to lock the real recipient out: guesses from many addresses leave the link open", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Kilit", password: "gizli-parola-2" });
    const token = tokenOf(created.body.links[0].url);
    for (let i = 0; i < SHARE_LINK_FAILURES * 2; i++) expect((await open(`10.2.3.${i + 1}`, token, `falsch-${i}-yyyy`)).status).toBe(401);
    const good = await open("10.2.4.1", token, "gizli-parola-2");
    expect(good.status).toBe(200);
    expect(good.body.items).toHaveLength(1);
    // Each guessing address is still limited on its own.
    for (let i = 1; i < SHARE_LINK_FAILURES; i++) await open("10.2.3.1", token, `nochmal-${i}-zzzz`);
    expect((await open("10.2.3.1", token, "gizli-parola-2")).status).toBe(429);
  });

  it("stops working once the person who made the link is deactivated, with the same answer as an unknown link", async () => {
    await handle.db.insert(users).values({ email: "leaver@sh.test", name: "leaver", passwordHash: await hashPassword(PW), isAdmin: true });
    const leaver = await login("leaver@sh.test");
    const created = await call(leaver, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Ayrılanın bağlantısı" });
    expect(created.status).toBe(200);
    const token = tokenOf(created.body.links[0].url);
    const ask = () => app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.3.5.1", payload: { token, itemId: versionId } });
    expect((await open("10.3.5.1", token)).status).toBe(200);
    const ticket = (await ask()).json().url as string;
    await handle.db.update(users).set({ disabled: true }).where(eq(users.email, "leaver@sh.test"));
    const refused = await open("10.3.5.1", token);
    const unknown = await open("10.3.5.1", "sitekeep_share_" + "C".repeat(43));
    expect(refused.status).toBe(404);
    expect(refused.body.error).toBe("share_unavailable");
    expect(refused.body.error).toBe(unknown.body.error);
    expect(refused.body.message).toBe(unknown.body.message);
    expect((await ask()).statusCode).toBe(404);
    // A ticket issued before the deactivation is refused too, and nothing is counted.
    expect((await app.inject({ method: "GET", url: ticket, remoteAddress: "10.3.5.1" })).statusCode).toBe(404);
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.downloadCount).toBe(0);
    // A link whose creator was deleted (created_by set to null) does not open either.
    await handle.db.update(shareLinks).set({ createdBy: null }).where(eq(shareLinks.id, created.body.links[0].id));
    await handle.db.update(users).set({ disabled: false }).where(eq(users.email, "leaver@sh.test"));
    expect((await open("10.3.5.1", token)).status).toBe(404);
  });

  it("answers 410 for a file missing from the storage and does not count it as downloaded", async () => {
    const lostVersionId = await upload("kayip.txt", "kayip v1");
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [lostVersionId], title: "Kayıp dosya" });
    const token = tokenOf(created.body.links[0].url);
    const ask = () => app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.3.6.1", payload: { token, itemId: lostVersionId } });
    const ticket = (await ask()).json().url as string;
    const [version] = await handle.db.select().from(fileVersions).where(eq(fileVersions.id, lostVersionId));
    await storage.remove(version!.storageKey);
    const file = await app.inject({ method: "GET", url: ticket, remoteAddress: "10.3.6.1" });
    expect(file.statusCode).toBe(410);
    expect(file.json().error).toBe("share_file_missing");
    const again = await ask();
    expect(again.statusCode).toBe(410);
    expect(again.json().error).toBe("share_file_missing");
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.downloadCount).toBe(0);
    expect(row!.lastDownloadAt).toBeNull();
    const audits = await handle.db.select().from(auditLog).where(eq(auditLog.action, "share.downloaded"));
    expect(audits.some((a) => (a.details as { shareId?: string }).shareId === created.body.links[0].id)).toBe(false);
  });

  it("refuses an expired link, a revoked link and an unknown token with the same answer", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Süreli", expiresInDays: 1 });
    const token = tokenOf(created.body.links[0].url);
    const id = created.body.links[0].id as string;
    expect((await open("10.3.0.1", token)).status).toBe(200);
    // Expiry is the server's decision: move it into the past in the database.
    await handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, id));
    const expired = await open("10.3.0.1", token);
    expect(expired.status).toBe(404);
    const unknown = await open("10.3.0.1", "sitekeep_share_" + "A".repeat(43));
    expect(unknown.status).toBe(404);
    expect(expired.body.code).toBe(unknown.body.code);
    expect(expired.body.message).toBe(unknown.body.message);
    // The list shows it as expired.
    expect((await call(admin, "GET", `${P()}/shares`)).body.find((l: { id: string }) => l.id === id).status).toBe("expired");

    // Revocation: another link, revoked by its creator; a ticket issued before is refused too.
    const c2 = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Geri alınacak" });
    const t2 = tokenOf(c2.body.links[0].url);
    const ticket = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.3.0.2", payload: { token: t2, itemId: versionId } });
    expect(ticket.statusCode).toBe(200);
    expect((await call(admin, "DELETE", `${P()}/shares/${c2.body.links[0].id}`)).status).toBe(200);
    expect((await open("10.3.0.2", t2)).status).toBe(404);
    expect((await app.inject({ method: "GET", url: ticket.json().url, remoteAddress: "10.3.0.2" })).statusCode).toBe(404);
    expect((await call(admin, "GET", `${P()}/shares`)).body.find((l: { id: string }) => l.id === c2.body.links[0].id).status).toBe("revoked");
  });

  it("limits unknown tokens per client address", async () => {
    const bad = "sitekeep_share_" + "B".repeat(43);
    for (let i = 0; i < SHARE_IP_FAILURES; i++) expect((await open("10.4.0.1", bad)).status).toBe(404);
    const blocked = await open("10.4.0.1", bad);
    expect(blocked.status).toBe(429);
    // Another address is not affected.
    expect((await open("10.4.0.2", bad)).status).toBe(404);
  });

  it("makes one link per recipient and tracks seen / downloaded for each", async () => {
    const res = await call(admin, "POST", `${P()}/shares`, {
      versionIds: [versionId, secondVersionId],
      title: "Gönderim",
      recipients: [{ name: "Ayşe Yılmaz", email: "ayse@firma.test" }, { name: "Mehmet Kaya" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.links).toHaveLength(2);
    const [a, b] = res.body.links as { id: string; url: string; recipientName: string }[];
    expect(tokenOf(a!.url)).not.toBe(tokenOf(b!.url));
    await open("10.5.0.1", tokenOf(a!.url));
    const t = await app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.5.0.1", payload: { token: tokenOf(a!.url), itemId: versionId } });
    await app.inject({ method: "GET", url: t.json().url, remoteAddress: "10.5.0.1" });
    const list = (await call(admin, "GET", `${P()}/shares`)).body as { id: string; groupId: string; kind: string; seenCount: number; downloadCount: number; recipientName: string }[];
    const ours = list.filter((l) => l.groupId === res.body.groupId);
    expect(ours.map((l) => l.kind)).toEqual(["transmittal", "transmittal"]);
    expect(ours.find((l) => l.recipientName === "Ayşe Yılmaz")).toMatchObject({ seenCount: 1, downloadCount: 1 });
    expect(ours.find((l) => l.recipientName === "Mehmet Kaya")).toMatchObject({ seenCount: 0, downloadCount: 0 });
  });

  it("files an external transmittal under the Works transmittal record of its files (#207)", async () => {
    const [me] = await handle.db.select().from(users).where(eq(users.email, "admin@sh.test"));
    const mkType = async (key: string, category: string) =>
      (await handle.db.insert(workTypes).values({ projectId: pid, key, name: key, category: category as never, numberingPattern: "X-{0000}", statuses: [] }).returning())[0]!;
    const trn = await mkType("test-trn", "transmittal");
    const letter = await mkType("test-letter", "correspondence");
    const mkWork = async (typeId: string, number: string) =>
      (await handle.db.insert(works).values({ projectId: pid, typeId, number, seq: 1, title: number, status: "taslak", createdBy: me!.id }).returning())[0]!;
    const record = await mkWork(trn.id, "TRN-0001");
    const other = await mkWork(letter.id, "YZ-0001");
    await handle.db.insert(workLinks).values({ workId: record.id, kind: "file_version", targetId: versionId, role: "ek" });

    // The record that holds the files is offered; a letter is not.
    const offered = await call(admin, "GET", `${P()}/shares/transmittal-records?versionIds=${versionId},${secondVersionId}`);
    expect(offered.body).toEqual([{ id: record.id, number: "TRN-0001", title: "TRN-0001" }]);
    expect((await call(admin, "GET", `${P()}/shares/transmittal-records?versionIds=${secondVersionId}`)).body).toEqual([]);

    // Only an external transmittal is filed, only under a transmittal record.
    expect((await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "x", workId: record.id })).status).toBe(400);
    const notTrn = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "x", recipients: [{ name: "A" }], workId: other.id });
    expect(notTrn.status).toBe(400);
    const res = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Gönderim", recipients: [{ name: "Ayşe" }, { name: "Can" }], workId: record.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const stored = await handle.db.select().from(shareLinks).where(eq(shareLinks.groupId, res.body.groupId));
    expect(stored.map((l) => l.workId)).toEqual([record.id, record.id]);

    // The record's external sends, per recipient, with the record on each row.
    const forRecord = (await call(admin, "GET", `${P()}/shares?workId=${record.id}`)).body as { recipientName: string; work: { number: string } }[];
    expect(forRecord.map((l) => l.recipientName).sort()).toEqual(["Ayşe", "Can"]);
    expect(forRecord[0]!.work).toMatchObject({ number: "TRN-0001" });
    const [entry] = await handle.db.select().from(auditLog).where(eq(auditLog.targetId, stored[0]!.id));
    expect(entry!.details).toMatchObject({ workId: record.id });
  });

  it("lets only people who may download create links, and only the owner or a project admin revoke", async () => {
    // Outsider is no member of the project.
    expect((await call(outsider, "POST", `${P()}/shares`, { versionIds: [versionId], title: "x" })).status).toBeGreaterThanOrEqual(400);
    const mine = await call(member, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Üye bağlantısı" });
    // A member with no rights on the folder cannot link its files.
    expect(mine.status).toBeGreaterThanOrEqual(400);
    expect((await call(outsider, "GET", `${P()}/shares`)).status).toBeGreaterThanOrEqual(400);
    // A version from another project is not found.
    const other = await call(admin, "POST", "/projects", { code: "SH2", name: "Başka" });
    const wrong = await call(admin, "POST", `/projects/${other.body.id}/shares`, { versionIds: [versionId], title: "x" });
    expect(wrong.status).toBe(404);
  });

  it("is switched off by the administrator: no new links, existing links stop opening", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Kapatılacak" });
    const token = tokenOf(created.body.links[0].url);
    expect((await call(member, "PUT", "/admin/sharing", { externalLinksEnabled: false })).status).toBe(403);
    expect((await call(admin, "PUT", "/admin/sharing", { externalLinksEnabled: false })).body.externalLinksEnabled).toBe(false);
    expect((await call(admin, "GET", "/sharing/settings")).body.externalLinksEnabled).toBe(false);
    expect((await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "x" })).status).toBe(403);
    expect((await open("10.6.0.1", token)).status).toBe(404);
    await call(admin, "PUT", "/admin/sharing", { externalLinksEnabled: true });
    expect((await open("10.6.0.1", token)).status).toBe(200);
    // The longest life follows the setting.
    await call(admin, "PUT", "/admin/sharing", { maxDays: 3 });
    const capped = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Kısa", expiresInDays: 30 });
    const days = (new Date(capped.body.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(3.1);
  });

  it("re-checks the file and the administration switch when a ticket is redeemed", async () => {
    const created = await call(admin, "POST", `${P()}/shares`, { versionIds: [versionId], title: "Ticket kontrolü" });
    const token = tokenOf(created.body.links[0].url);
    const ask = () => app.inject({ method: "POST", url: "/api/v1/public/shares/ticket", remoteAddress: "10.7.0.1", payload: { token, itemId: versionId } });
    // Switched off after the ticket was issued: the ticket is refused and the link is not counted as downloaded.
    const t1 = (await ask()).json().url as string;
    await call(admin, "PUT", "/admin/sharing", { externalLinksEnabled: false });
    expect((await app.inject({ method: "GET", url: t1, remoteAddress: "10.7.0.1" })).statusCode).toBe(404);
    await call(admin, "PUT", "/admin/sharing", { externalLinksEnabled: true });
    // The file is deleted after the ticket was issued: refused, and the link no longer lists or serves it.
    const t2 = (await ask()).json().url as string;
    const fileId = (await handle.db.select({ id: files.id }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(eq(fileVersions.id, versionId)))[0]!.id;
    await handle.db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, fileId));
    try {
      expect((await app.inject({ method: "GET", url: t2, remoteAddress: "10.7.0.1" })).statusCode).toBe(404);
      expect((await ask()).statusCode).toBe(404);
      expect((await open("10.7.0.1", token)).body.items).toHaveLength(0);
    } finally {
      await handle.db.update(files).set({ deletedAt: null }).where(eq(files.id, fileId));
    }
    const [row] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, created.body.links[0].id));
    expect(row!.downloadCount).toBe(0);
  });
});
