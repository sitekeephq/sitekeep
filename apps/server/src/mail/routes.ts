/**
 * Administration → E-mail (SMTP).
 *   GET  /admin/smtp        settings in force (no password), source, whether the Privacy Centre switch is on
 *   PUT  /admin/smtp        save (password encrypted); rebuilds the mailer, no restart; 409 while the environment decides
 *   POST /admin/smtp/test   one test e-mail to the typed address only; the result and the SMTP error
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { SmtpSettingsFields, SmtpTestResultDto } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { audit } from "../core/platform/audit.js";
import { redactSecrets } from "../core/platform/error-ring.js";
import { HttpError, conflict, forbidden } from "../core/platform/http.js";
import { FailureLimiter } from "../oauth/rate-limit.js";
import { outboundCall } from "../privacy/outbound.js";
import { DEFAULT_LANGUAGE, msg, render, requestLanguage, tFor } from "../i18n/index.js";
import type { LetterMailer } from "../works/letter.js";
import { buildMailer, getStoredSmtp, smtpInputSchema, type MailerHolder, type SmtpInput } from "./mailer.js";

const TEST_TIMEOUT_MS = 15_000;
const TESTS_PER_MINUTE = 5;

function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw forbidden(msg("admin:errors.adminOnly"));
}

const testBody = z
  .object({
    to: z.string().trim().max(200).pipe(z.email(render(DEFAULT_LANGUAGE, msg("admin:smtp.errors.testTo")))),
    /** The form's values, to test before saving; without it the settings in force are tested. */
    config: smtpInputSchema.optional(),
  })
  .strict();

/** What went wrong, as text for the screen: error code and server answer, never a password or URL credentials. */
export function smtpErrorText(err: unknown, secrets: (string | null | undefined)[] = []): string {
  const e = err as { code?: unknown; response?: unknown; message?: unknown };
  const parts = [typeof e?.code === "string" ? e.code : null, typeof e?.message === "string" ? e.message : String(err)];
  let text = parts.filter(Boolean).join(": ");
  if (typeof e?.response === "string" && !text.includes(e.response)) text += ` (${e.response})`;
  for (const s of secrets) if (s && s.length >= 3) text = text.split(s).join("***");
  return redactSecrets(text).slice(0, 500);
}

export async function smtpRoutes(api: FastifyInstance, deps: ResolvedDeps, holder: MailerHolder) {
  const { db } = deps;
  const testLimiter = new FailureLimiter(TESTS_PER_MINUTE, 60_000);

  api.get("/admin/smtp", async (req) => {
    requireAdmin(req);
    return holder.dto();
  });

  api.put("/admin/smtp", async (req) => {
    requireAdmin(req);
    if (holder.envLocked()) throw conflict(msg("admin:smtp.errors.locked"));
    const input = smtpInputSchema.parse(req.body);
    const before = await getStoredSmtp(db);
    await holder.save(input, req.user!.id);
    const { password, ...fields } = input;
    await audit(db, {
      userId: req.user!.id,
      action: "admin.smtp.updated",
      // Never the password: only whether it was set, replaced or removed.
      details: {
        ...fields,
        user: input.auth === "none" ? "" : input.user,
        passwordChanged: password === undefined ? false : password === "" ? "removed" : before?.passwordEnc ? "replaced" : "set",
      },
    });
    return holder.dto();
  });

  api.post("/admin/smtp/test", async (req): Promise<SmtpTestResultDto> => {
    requireAdmin(req);
    const body = testBody.parse(req.body);
    const wait = testLimiter.retryAfter(req.user!.id);
    if (wait) throw new HttpError(429, "rate_limited", msg("admin:smtp.errors.testRateLimited", { seconds: wait }));
    testLimiter.fail(req.user!.id);

    let mailer: LetterMailer | null;
    let own = false;
    let password: string | null = null;
    if (body.config && !holder.envLocked()) {
      const c: SmtpInput = body.config;
      password = c.auth === "password" ? (c.password !== undefined ? c.password : await holder.storedPassword()) : null;
      mailer = buildMailer(c as SmtpSettingsFields, password);
      own = true;
    } else {
      mailer = holder.current();
    }
    if (!mailer) throw new HttpError(400, "smtp_not_configured", msg("admin:smtp.errors.notConfigured"));

    const t = tFor(requestLanguage(req));
    const started = Date.now();
    let error: string | null = null;
    const m = mailer;
    let timer: NodeJS.Timeout | undefined;
    try {
      const subject = t("admin:smtp.test.subject");
      const text = t("admin:smtp.test.body", { host: m.host ?? "" });
      await outboundCall(
        "eposta",
        m.host ?? "localhost",
        { connection: "smtp", method: "SMTP", bytesOut: Buffer.byteLength(text), details: { kind: "smtp_test" } },
        () =>
          Promise.race([
            m.transport.sendMail({
              from: m.from,
              // Only the typed address; the explicit envelope keeps it so whatever the headers say.
              to: body.to,
              envelope: { from: bareAddress(m.from), to: [body.to] },
              ...(m.replyTo ? { replyTo: m.replyTo } : {}),
              subject,
              text,
              textEncoding: "quoted-printable",
              headers: { "X-Mailer": "SiteKeep" },
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Object.assign(new Error(render(DEFAULT_LANGUAGE, msg("admin:smtp.errors.timeout"))), { code: "ETIMEDOUT" })), TEST_TIMEOUT_MS);
            }),
          ]),
      );
    } catch (err) {
      error = smtpErrorText(err, [password]);
    } finally {
      clearTimeout(timer);
      if (own) (m.transport as { close?: () => void }).close?.();
    }
    const ok = error === null;
    // The address is personal data: the audit log keeps it in its personal part (email), not in the details.
    await audit(db, { userId: req.user!.id, action: "admin.smtp.tested", details: { email: body.to, ok } });
    return { ok, error, durationMs: Date.now() - started };
  });
}

function bareAddress(from: string): string {
  const m = /<([^>]+)>\s*$/.exec(from);
  return m ? m[1]! : from;
}
