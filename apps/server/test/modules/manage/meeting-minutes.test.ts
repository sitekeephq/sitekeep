// Meeting attendance and minutes sent to the participants (#207, Manage 0.7.0): attendance per
// attendee in the minutes, "Tutanağı yayınla" notifies and e-mails the participants with an account
// (active project members), never external attendees or the sender.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { auditLog, notifications, users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";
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
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-minutes-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({
    db: handle.db,
    storage,
    jobs: new JobQueue(handle.db, storage),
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
  const call = async (method: string, url: string, payload?: unknown, lang?: string) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie, ...(lang && { "x-sitekeep-language": lang }) }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  return { get: (u: string) => call("GET", u), getIn: (lang: string, u: string) => call("GET", u, undefined, lang), post: (u: string, p?: unknown) => call("POST", u, p ?? {}), put: (u: string, p: unknown) => call("PUT", u, p) };
}

describe.skipIf(!moduleAtLeast("manage", "0.7.0"))("meeting attendance and minutes to participants (#207)", () => {
  it("keeps attendance, publishes the minutes to the participants with an account", async () => {
    const admin = api(await login("admin@7d.test"));
    const pid = (await admin.post("/projects", { code: "MIN", name: "Tutanak" })).body.id as string;
    const ids: Record<string, string> = {};
    for (const key of ["semih", "aytug", "eda"]) {
      ids[key] = (await admin.post("/users", { email: `${key}@min.test`, name: key, password: PW })).body.id;
      await admin.post(`/projects/${pid}/members`, { email: `${key}@min.test` });
    }
    const semih = api(await login("semih@min.test"));
    const m = await semih.post(`/projects/${pid}/works`, { typeKey: "toplanti", title: "Koordinasyon", fields: { tur: "Koordinasyon", tarih: "2026-11-30" } });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    const mid = m.body.id as string;
    // Nothing to publish before the minutes are saved.
    expect((await semih.post(`/projects/${pid}/works/${mid}/minutes/publish`)).status).toBe(400);
    const save = await semih.put(`/projects/${pid}/works/${mid}/meeting`, {
      attendees: [
        { userId: ids.semih, attendance: "present" },
        { userId: ids.aytug, attendance: "excused" },
        { name: "Dış Danışman", companyText: "ABC", attendance: "present" },
      ],
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const d = (await semih.get(`/projects/${pid}/works/${mid}`)).body;
    expect(d.build.meeting.attendees.map((x: { attendance: string; present: boolean }) => [x.attendance, x.present])).toEqual([
      ["present", true],
      ["excused", false],
      ["present", true],
    ]);
    expect((await semih.put(`/projects/${pid}/works/${mid}/meeting`, { attendees: [{ userId: ids.semih, attendance: "maybe" }] })).status).toBe(400);
    expect((await semih.put(`/projects/${pid}/works/${mid}/minutes`, { items: [{ konu: "Kalıp", sorumluUserId: ids.eda, termin: "2026-12-10" }] })).status).toBe(200);

    sent.length = 0;
    const pub = await semih.post(`/projects/${pid}/works/${mid}/minutes/publish`);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    // aytuğ (attendee) and eda (action owner); not semih (the sender), not the external attendee.
    expect(pub.body).toMatchObject({ recipients: 2, skippedExternal: 1 });
    const rows = await handle.db.select().from(notifications).where(eq(notifications.kind, "meeting.minutes"));
    expect(rows.map((r) => r.userId).sort()).toEqual([ids.aytug, ids.eda].sort());
    await settleNotificationMail();
    expect(sent.map((x) => x.to).sort()).toEqual(["aytug@min.test", "eda@min.test"]);
    const audits = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "work.minutes_published"), eq(auditLog.targetId, mid)));
    expect(audits).toHaveLength(1);
    // The timeline entries the module writes follow the reader's language (#289).
    const messages = async (lang: string) => ((await semih.getIn(lang, `/projects/${pid}/works/${mid}`)).body.events as { message: string | null }[]).map((e) => e.message);
    expect(await messages("tr")).toEqual(expect.arrayContaining(["1 madde, 1 yeni eylem", "Tutanak 2 kişiye gönderildi"]));
    expect(await messages("en")).toEqual(expect.arrayContaining(["Items: 1; new actions: 1", "Minutes sent to 2 people"]));
    // The PDF shows the attendance.
    expect((await semih.get(`/projects/${pid}/works/${mid}/minutes.pdf`)).status).toBe(200);
    // Others in the project cannot publish someone else's minutes without edit rights.
    const eda = api(await login("eda@min.test"));
    expect((await eda.post(`/projects/${pid}/works/${mid}/minutes/publish`)).status).toBeGreaterThanOrEqual(400);
  });
});
