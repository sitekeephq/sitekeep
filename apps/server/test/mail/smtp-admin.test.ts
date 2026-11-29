// Administration → E-mail (SMTP) (issue #215): settings saved with an encrypted password that is never
// shown back, environment precedence (locked), the mailer rebuilt on save so every sender uses it without a
// restart, the test e-mail (success, SMTP error, rate limit, audit), redaction, and the safety rule that
// switching SMTP on never sends anything that was queued before.
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { redactSecrets } from "../../src/core/platform/error-ring.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, invitations, systemSettings, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { MailerHolder, fieldsFromEnv } from "../../src/mail/mailer.js";
import { dispatchNotificationMail, settleNotificationMail } from "../../src/workflow/notification-mail.js";

const PW = "Sifre-1234567";
const SMTP_PW = "s3cret-smtp-pw";

/** A tiny SMTP server: records messages, checks AUTH PLAIN/LOGIN, can refuse the password (535). */
interface Received {
  from: string;
  to: string[];
  data: string;
  auth: { user: string; pass: string } | null;
}
function fakeSmtp(opts: { user?: string; pass?: string } = {}) {
  const received: Received[] = [];
  const server = net.createServer((sock) => {
    let cur: Received = { from: "", to: [], data: "", auth: null };
    let mode: "cmd" | "data" | "login-user" | "login-pass" = "cmd";
    let buf = "";
    let loginUser = "";
    const send = (s: string) => sock.write(s + "\r\n");
    const checkAuth = (user: string, pass: string) => {
      if (opts.user !== undefined && (user !== opts.user || pass !== opts.pass)) return send("535 5.7.8 Authentication credentials invalid");
      cur.auth = { user, pass };
      send("235 2.7.0 Authentication successful");
    };
    send("220 fake ESMTP");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (mode === "data") {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          received.push(cur);
          cur = { from: "", to: [], data: "", auth: cur.auth };
          mode = "cmd";
          send("250 2.0.0 queued");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        if (mode === "login-user") {
          loginUser = Buffer.from(line, "base64").toString();
          mode = "login-pass";
          send("334 " + Buffer.from("Password:").toString("base64"));
        } else if (mode === "login-pass") {
          mode = "cmd";
          checkAuth(loginUser, Buffer.from(line, "base64").toString());
        } else if (/^EHLO|^HELO/i.test(line)) {
          sock.write("250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        } else if (/^AUTH PLAIN/i.test(line)) {
          const [, user, pass] = Buffer.from(line.split(" ")[2] ?? "", "base64").toString().split("\0");
          checkAuth(user ?? "", pass ?? "");
        } else if (/^AUTH LOGIN/i.test(line)) {
          mode = "login-user";
          send("334 " + Buffer.from("Username:").toString("base64"));
        } else if (/^MAIL FROM/i.test(line)) {
          cur.from = /<([^>]*)>/.exec(line)?.[1] ?? "";
          send("250 ok");
        } else if (/^RCPT TO/i.test(line)) {
          cur.to.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
          send("250 ok");
        } else if (/^DATA/i.test(line)) {
          mode = "data";
          send("354 go");
        } else if (/^QUIT/i.test(line)) {
          send("221 bye");
          sock.end();
        } else send("250 ok");
      }
    });
    sock.on("error", () => undefined);
  });
  return new Promise<{ port: number; received: Received[]; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      }),
    ),
  );
}

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  dir: string;
  holder: MailerHolder;
  cookie: string;
  ids: { admin: string; member: string; pending: string; disabled: string };
}

async function start(env: NodeJS.ProcessEnv = {}): Promise<Ctx> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-smtp-"));
  const handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  const secretKey = Buffer.alloc(32, 7);
  const holder = new MailerHolder({ db: handle.db, secretKey, env });
  const app = await buildApp({
    db: handle.db,
    storage,
    jobs: new JobQueue(handle.db, storage),
    oauth: { publicUrl: "https://cde.example.test" },
    secretKey,
    mailerHolder: holder,
  });
  const passwordHash = await hashPassword(PW);
  const rows = await handle.db
    .insert(users)
    .values([
      { email: "admin@7d.test", name: "Admin", passwordHash, isAdmin: true },
      { email: "member@7d.test", name: "Member", passwordHash },
      { email: "pending@7d.test", name: "Pending", passwordHash, pending: true },
      { email: "off@7d.test", name: "Off", passwordHash, disabled: true },
    ])
    .returning({ id: users.id, email: users.email });
  const id = (e: string) => rows.find((r) => r.email === e)!.id;
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@7d.test", password: PW } });
  const cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  return { app, handle, dir, holder, cookie, ids: { admin: id("admin@7d.test"), member: id("member@7d.test"), pending: id("pending@7d.test"), disabled: id("off@7d.test") } };
}

async function stop(c: Ctx) {
  await c.app.close();
  await c.handle.close();
  rmSync(c.dir, { recursive: true, force: true });
}

const call = async (c: Ctx, method: string, url: string, payload?: unknown, cookie = c.cookie) => {
  const res = await c.app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
  return { status: res.statusCode, body: res.body ? (res.json() as any) : null };
};

const form = (port: number, extra: Record<string, unknown> = {}) => ({
  host: "127.0.0.1",
  port,
  security: "none",
  auth: "password",
  user: "mailer",
  password: SMTP_PW,
  fromName: "SiteKeep Server",
  fromAddress: "sitekeep@example.test",
  replyTo: "help@example.test",
  ...extra,
});

describe("settings", () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await start();
  });
  afterAll(() => stop(c));

  it("is for administrators only", async () => {
    const res = await c.app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "member@7d.test", password: PW } });
    const cookie = `cde_session=${res.cookies.find((k) => k.name === "cde_session")!.value}`;
    expect((await call(c, "GET", "/admin/smtp", undefined, cookie)).status).toBe(403);
    expect((await call(c, "PUT", "/admin/smtp", form(2525), cookie)).status).toBe(403);
    expect((await call(c, "POST", "/admin/smtp/test", { to: "a@b.test" }, cookie)).status).toBe(403);
  });

  it("validates host, port, security and addresses", async () => {
    for (const bad of [
      form(25, { host: "mail server" }),
      form(25, { host: "smtp://x" }),
      form(0),
      form(70000),
      form(25, { security: "tls" }),
      form(25, { fromAddress: "not-an-address" }),
      form(25, { replyTo: "nope" }),
      form(25, { fromName: "A\r\nBcc: x@y.z" }),
    ])
      expect((await call(c, "PUT", "/admin/smtp", bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await call(c, "GET", "/admin/smtp")).body).toMatchObject({ configured: false, source: "none" });
  });

  it("saves, stores the password encrypted and never returns it; audit has no password", async () => {
    const res = await call(c, "PUT", "/admin/smtp", form(2525));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ host: "127.0.0.1", port: 2525, security: "none", auth: "password", user: "mailer", fromName: "SiteKeep Server", fromAddress: "sitekeep@example.test", replyTo: "help@example.test", hasPassword: true, source: "settings", locked: false, configured: true, privacyEnabled: true });
    expect(JSON.stringify(res.body)).not.toContain(SMTP_PW);
    expect(JSON.stringify((await call(c, "GET", "/admin/smtp")).body)).not.toContain(SMTP_PW);
    const [row] = await c.handle.db.select().from(systemSettings).where(eq(systemSettings.key, "mail.smtp"));
    expect(JSON.stringify(row!.value)).not.toContain(SMTP_PW);
    expect((row!.value as any).passwordEnc).toMatch(/^aesgcm1:/);
    const rows = await c.handle.db.select().from(auditLog).where(eq(auditLog.action, "admin.smtp.updated"));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.details)).not.toContain(SMTP_PW);
    expect(rows[0]!.details).toMatchObject({ host: "127.0.0.1", passwordChanged: "set" });
    expect(rows[0]!.details).not.toHaveProperty("password");
  });

  it("keeps the password when it is not sent and removes it with an empty one", async () => {
    const { password: _p, ...noPw } = form(2525, { fromName: "Renamed" });
    const kept = await call(c, "PUT", "/admin/smtp", noPw);
    expect(kept.body).toMatchObject({ hasPassword: true, fromName: "Renamed" });
    expect(await c.holder.storedPassword()).toBe(SMTP_PW);
    const removed = await call(c, "PUT", "/admin/smtp", form(2525, { password: "" }));
    expect(removed.body.hasPassword).toBe(false);
    const rows = await c.handle.db.select().from(auditLog).where(eq(auditLog.action, "admin.smtp.updated"));
    expect(rows.map((r) => (r.details as any).passwordChanged)).toEqual(["set", false, "removed"]);
  });

  it("drops the stored password when authentication is switched to none", async () => {
    await call(c, "PUT", "/admin/smtp", form(2525));
    const res = await call(c, "PUT", "/admin/smtp", form(2525, { auth: "none" }));
    expect(res.body).toMatchObject({ auth: "none", hasPassword: false, user: "" });
  });
});

describe("environment precedence", () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await start({ CDE_SMTP_URL: "smtps://envuser:envpass@mail.env.test:465", CDE_SMTP_FROM: "SiteKeep <env@example.test>" });
  });
  afterAll(() => stop(c));

  it("shows the environment, locked, without its password, and refuses to save", async () => {
    const res = await call(c, "GET", "/admin/smtp");
    expect(res.body).toMatchObject({ source: "env", locked: true, configured: true, host: "mail.env.test", port: 465, security: "ssl", auth: "password", user: "envuser", fromName: "SiteKeep", fromAddress: "env@example.test", hasPassword: true });
    expect(JSON.stringify(res.body)).not.toContain("envpass");
    expect((await call(c, "PUT", "/admin/smtp", form(2525))).status).toBe(409);
    expect(c.holder.current()?.host).toBe("mail.env.test:465");
  });

  it("needs both variables", () => {
    expect(fieldsFromEnv({ CDE_SMTP_URL: "smtp://x:25" })).toBeNull();
    expect(fieldsFromEnv({ CDE_SMTP_FROM: "a@b.test" })).toBeNull();
  });
});

describe("rebuilt on save: every sender uses the new mailer without a restart", () => {
  let c: Ctx;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  beforeAll(async () => {
    c = await start();
    smtp = await fakeSmtp({ user: "mailer", pass: SMTP_PW });
  });
  afterAll(async () => {
    await smtp.close();
    await stop(c);
  });

  it("invitations, security alerts, workflow e-mails and the letter mailer", async () => {
    const [p] = await call(c, "POST", "/projects", { code: "SM", name: "Smtp Project" }).then((r) => [r.body]);
    expect(p?.id, "project").toBeTruthy();
    // 1. No SMTP: the inviter gets the link.
    const before = await call(c, "POST", `/projects/${p.id}/invitations`, { email: "first@example.com", language: "en" });
    expect(before.body.invitation).toMatchObject({ mailed: false, mailSkipped: "smtp_not_configured" });
    expect(c.holder.current()).toBeNull();

    await call(c, "PUT", "/admin/security-alerts/settings", { emailTo: ["soc@7d.test"] });
    expect(((await call(c, "GET", "/admin/security-alerts/settings")).body as any).mail).toBe("smtp_not_configured");

    // 2. Saved on the screen: the next mails use it, no restart.
    expect((await call(c, "PUT", "/admin/smtp", form(smtp.port))).status).toBe(200);
    expect(((await call(c, "GET", "/admin/security-alerts/settings")).body as any).mail).toBeNull();
    // Nothing queued before was sent by switching SMTP on.
    expect(smtp.received).toHaveLength(0);

    const inv = await call(c, "POST", `/projects/${p.id}/invitations`, { email: "second@example.com", language: "en" });
    expect(inv.body.invitation.mailed).toBe(true);
    expect(smtp.received.at(-1)).toMatchObject({ to: ["second@example.com"], from: "sitekeep@example.test", auth: { user: "mailer", pass: SMTP_PW } });
    expect(smtp.received.at(-1)!.data).toMatch(/Reply-To: help@example\.test/i);
    expect(smtp.received.at(-1)!.data).toMatch(/From: "?SiteKeep Server"? <sitekeep@example\.test>/);

    // Workflow e-mail (configured once in buildApp with a function, not a fixed mailer).
    const n = smtp.received.length;
    dispatchNotificationMail([c.ids.member], { projectId: null, kind: "review.assigned", title: "Review assigned" });
    await settleNotificationMail();
    expect(smtp.received.slice(n).map((m) => m.to)).toEqual([["member@7d.test"]]);

    // Security alert e-mail.
    const m = smtp.received.length;
    await call(c, "PATCH", `/users/${c.ids.member}`, { isAdmin: true });
    await call(c, "GET", "/admin/security-alerts");
    expect(smtp.received.slice(m).some((r) => r.to.includes("soc@7d.test"))).toBe(true);

    // Letters read deps.mailer: the holder's mailer, with its sender and Reply-To.
    expect(c.holder.current()).toMatchObject({ from: '"SiteKeep Server" <sitekeep@example.test>', replyTo: "help@example.test" });

    // 3. Removing the settings (no host) is not possible from the screen, but a new save replaces the mailer again.
    await call(c, "PUT", "/admin/smtp", form(smtp.port, { fromAddress: "other@example.test", fromName: "" }));
    expect(c.holder.current()?.from).toBe("other@example.test");
  });
});

describe("safety: nothing old is sent when SMTP is switched on", () => {
  let c: Ctx;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  beforeAll(async () => {
    c = await start();
    smtp = await fakeSmtp();
  });
  afterAll(async () => {
    await smtp.close();
    await stop(c);
  });

  it("pending invitations are only mailed on create and resend, never by enabling SMTP", async () => {
    const created = await call(c, "POST", "/projects", { code: "SF", name: "Safe" });
    const pid = created.body.id;
    const inv = await call(c, "POST", `/projects/${pid}/invitations`, { email: "waiting@example.com", language: "en" });
    expect(inv.body.invitation.mailed).toBe(false);
    const [row] = await c.handle.db.select().from(invitations);
    expect(row!.mailedAt).toBeNull();

    // Switching SMTP on (and reloading again) sends nothing, even a minute later.
    expect((await call(c, "PUT", "/admin/smtp", form(smtp.port, { auth: "none", password: undefined }))).status).toBe(200);
    await c.holder.reload();
    await new Promise((r) => setTimeout(r, 150));
    expect(smtp.received).toHaveLength(0);
    expect((await c.handle.db.select().from(invitations))[0]!.mailedAt).toBeNull();

    // Resending is the explicit action that mails it.
    const resend = await call(c, "POST", `/projects/${pid}/invitations/${row!.id}/resend`, { language: "en" });
    expect(resend.status, JSON.stringify(resend.body)).toBe(200);
    expect(smtp.received.map((r) => r.to)).toEqual([["waiting@example.com"]]);
  });

  it("workflow e-mails skip pending and disabled users and send nothing for earlier events", async () => {
    smtp.received.length = 0;
    dispatchNotificationMail([c.ids.pending, c.ids.disabled], { projectId: null, kind: "review.assigned", title: "Review assigned" });
    await settleNotificationMail();
    expect(smtp.received).toHaveLength(0);
    dispatchNotificationMail([c.ids.pending, c.ids.disabled, c.ids.member], { projectId: null, kind: "review.assigned", title: "Review assigned" });
    await settleNotificationMail();
    expect(smtp.received.map((r) => r.to)).toEqual([["member@7d.test"]]);
  });

  it("respects the Privacy Centre switch", async () => {
    smtp.received.length = 0;
    await call(c, "PUT", "/admin/privacy/connections/smtp", { enabled: false });
    expect((await call(c, "GET", "/admin/smtp")).body.privacyEnabled).toBe(false);
    dispatchNotificationMail([c.ids.member], { projectId: null, kind: "review.assigned", title: "Review assigned" });
    await settleNotificationMail();
    const test = await call(c, "POST", "/admin/smtp/test", { to: "x@example.com" });
    expect(test.body.ok).toBe(false);
    expect(smtp.received).toHaveLength(0);
    await call(c, "PUT", "/admin/privacy/connections/smtp", { enabled: true });
  });
});

describe("test e-mail", () => {
  let c: Ctx;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  beforeAll(async () => {
    c = await start();
    smtp = await fakeSmtp({ user: "mailer", pass: SMTP_PW });
  });
  afterEach(() => {
    smtp.received.length = 0;
  });
  afterAll(async () => {
    await smtp.close();
    await stop(c);
  });

  it("is refused without an address or settings", async () => {
    expect((await call(c, "POST", "/admin/smtp/test", { to: "not-an-address" })).status).toBe(400);
    expect((await call(c, "POST", "/admin/smtp/test", { to: "a@example.com" })).status).toBe(400);
  });

  it("sends to the typed address only, and audits the address without the password", async () => {
    await call(c, "PUT", "/admin/smtp", form(smtp.port));
    const res = await call(c, "POST", "/admin/smtp/test", { to: "Typed@Example.com" });
    expect(res.body).toMatchObject({ ok: true, error: null });
    expect(smtp.received).toHaveLength(1);
    expect(smtp.received[0]!.to).toEqual(["Typed@example.com"]);
    expect(smtp.received[0]!.data).not.toMatch(/\bBcc:|\bCc:/i);
    const rows = await c.handle.db.select().from(auditLog).where(eq(auditLog.action, "admin.smtp.tested"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).toMatchObject({ ok: true });
    expect(JSON.stringify(rows[0]!.details)).not.toContain(SMTP_PW);
  });

  it("tests unsaved fields (the stored password when none is typed) and shows the SMTP error", async () => {
    const ok = await call(c, "POST", "/admin/smtp/test", { to: "a@example.com", config: form(smtp.port, { password: undefined }) });
    expect(ok.body.ok).toBe(true);
    const bad = await call(c, "POST", "/admin/smtp/test", { to: "a@example.com", config: form(smtp.port, { password: "wrong-pw-123" }) });
    expect(bad.status).toBe(200);
    expect(bad.body.ok).toBe(false);
    expect(bad.body.error).toMatch(/535|credentials/i);
    expect(bad.body.error).not.toContain("wrong-pw-123");
    // The saved settings were not changed by testing.
    expect(await c.holder.storedPassword()).toBe(SMTP_PW);
  });

  it("shows a connection error", async () => {
    const closed = await fakeSmtp();
    const port = closed.port;
    await closed.close();
    const res = await call(c, "POST", "/admin/smtp/test", { to: "a@example.com", config: form(port, { auth: "none" }) });
    expect(res.body).toMatchObject({ ok: false });
    expect(res.body.error).toMatch(/ECONNREFUSED|ECONNECTION|connect/i);
  });

  it("is limited to 5 a minute per administrator", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await call(c, "POST", "/admin/smtp/test", { to: "a@example.com" })).status);
    expect(statuses.slice(-1)).toEqual([429]);
  });
});

describe("redaction", () => {
  it("masks passwords in SMTP URLs", () => {
    expect(redactSecrets("connect failed smtp://user:pa55@mail.local:587")).toBe("connect failed smtp://user:***@mail.local:587");
    expect(redactSecrets("smtps://u:p%40ss@h:465/")).toContain("smtps://u:***@h");
    expect(redactSecrets("postgres://app:hunter2@db/x")).not.toContain("hunter2");
    expect(redactSecrets("no credentials smtp://mail.local:25")).toBe("no credentials smtp://mail.local:25");
  });
});
