// Platform 0.5.0 / 0.6.0 (#189, #207): digest e-mails, project rules and templates, channels
// (encrypted, off in the Privacy Centre), and scheduled report e-mails — through the core.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
import { runDueReminders } from "../../../src/workflow/reminders.js";
import { settleNotificationMail } from "../../../src/workflow/notification-mail.js";
import { moduleAtLeast } from "../../helpers/modules.js";

const PW = "Sifre-1234567";
const sent: SendMailOptions[] = [];
const json = nodemailer.createTransport({ jsonTransport: true });
const capture = { sendMail: async (m: SendMailOptions) => (sent.push(m), json.sendMail(m)) } as unknown as Transporter;
let handle: DbHandle;
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-pnotify-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({
    db: handle.db,
    storage,
    jobs: new JobQueue(handle.db, storage),
    secretKey: Buffer.alloc(32, 7),
    oauth: { publicUrl: "https://cde.example.test" },
    mailer: { transport: capture, from: "sitekeep@example.test", host: "mail.example.test:587" },
  });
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
function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  return { get: (u: string) => call("GET", u), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), put: (u: string, p: unknown) => call("PUT", u, p), patch: (u: string, p: unknown) => call("PATCH", u, p), del: (u: string) => call("DELETE", u) };
}

describe.skipIf(!moduleAtLeast("platform", "0.6.0"))("Platform notifications and report schedules", () => {
  let admin: ReturnType<typeof api>;
  let ayse: ReturnType<typeof api>;
  let pid: string;
  const ids: Record<string, string> = {};

  it("sets up", async () => {
    admin = api(await login("admin@7d.test"));
    pid = (await admin.post("/projects", { code: "PN", name: "Bildirim" })).body.id;
    for (const key of ["ayse", "bora"]) {
      ids[key] = (await admin.post("/users", { email: `${key}@pn.test`, name: key, password: PW })).body.id;
      await admin.post(`/projects/${pid}/members`, { email: `${key}@pn.test` });
    }
    ayse = api(await login("ayse@pn.test"));
  });

  it("channels: admin only, secret never returned, off in the Privacy Centre", async () => {
    expect((await ayse.post("/notify/channels", { name: "x", kind: "slack", url: "https://hooks.slack.com/services/A/B/C" })).status).toBe(403);
    expect((await admin.post("/notify/channels", { name: "x", kind: "slack", url: "https://evil.example/x" })).status).toBe(400);
    const c = await admin.post("/notify/channels", { name: "Saha", kind: "webhook", url: "https://hooks.example.test/in", secret: "s3cret" });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(JSON.stringify(c.body)).not.toContain("s3cret");
    expect(JSON.stringify(c.body)).not.toContain("/in");
    const test = await admin.post(`/notify/channels/${c.body.id}/test`);
    expect(test.body).toMatchObject({ ok: false, blocked: true });
  });

  it("rules and templates: project admins only", async () => {
    expect((await ayse.get(`/projects/${pid}/notify/rules`)).status).toBe(403);
    const t = await admin.get(`/projects/${pid}/notify/templates`);
    expect(t.status).toBe(200);
    const save = await admin.put(`/projects/${pid}/notify/templates/assigned/tr`, { subject: "[{{project}}] Size iş: {{title}}", body: "Merhaba {{name}}\n{{url}}" });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect(save.body.custom).toBe(true);
  });

  it("digest: a daily reader gets one digest instead of the e-mail", async () => {
    expect((await ayse.put("/notify/prefs", { frequency: { assigned: "daily" } })).status).toBe(200);
    sent.length = 0;
    const w = await admin.post(`/projects/${pid}/works`, { typeKey: "aksiyon", title: "Kalıp kontrolü", assigneeUserId: ids.ayse });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    await settleNotificationMail();
    expect(sent.filter((m) => m.to === "ayse@pn.test")).toHaveLength(0);
    // 08:00 local tomorrow: the daily digest goes out once.
    const tomorrow = new Date(Date.now() + 86400000);
    tomorrow.setHours(8, 0, 0, 0);
    await runDueReminders(handle.db, tomorrow);
    await runDueReminders(handle.db, new Date(tomorrow.getTime() + 15 * 60000));
    const digests = sent.filter((m) => m.to === "ayse@pn.test");
    expect(digests).toHaveLength(1);
    expect(String(digests[0]!.text)).toContain("Kalıp kontrolü");
  });

  it("report schedules: owner or admin, recipients who can open it, one e-mail per period with a link", async () => {
    const d = await admin.post(`/projects/${pid}/reports`, { name: "Haftalık", html: "<h1>x</h1>", queries: [], sharing: "admins" });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const rid = d.body.id as string;
    expect((await ayse.get(`/projects/${pid}/reports/${rid}/schedules`)).status).toBeGreaterThanOrEqual(400);
    // ayşe cannot open an admins-only dashboard.
    expect((await admin.post(`/projects/${pid}/reports/${rid}/schedules`, { frequency: "daily", recipientIds: [ids.ayse] })).status).toBe(400);
    expect((await admin.patch(`/projects/${pid}/reports/${rid}`, { sharing: "project" })).status).toBe(200);
    const s = await admin.post(`/projects/${pid}/reports/${rid}/schedules`, { frequency: "daily", recipientIds: [ids.ayse, ids.bora] });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body[0]).toMatchObject({ frequency: "daily", enabled: true });
    sent.length = 0;
    const at = new Date(Date.now() + 2 * 86400000);
    at.setHours(9, 0, 0, 0);
    await runDueReminders(handle.db, at);
    await runDueReminders(handle.db, new Date(at.getTime() + 15 * 60000));
    const mails = sent.filter((m) => String(m.subject).includes("Haftalık"));
    expect(mails.map((m) => m.to).sort()).toEqual(["ayse@pn.test", "bora@pn.test"]);
    expect(String(mails[0]!.text)).toContain(`https://cde.example.test/projects/${pid}/reports/${rid}`);
    void eq;
  });
});
