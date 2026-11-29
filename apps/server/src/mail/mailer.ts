/**
 * The installation's mailer (Administration → E-mail). One holder keeps the mailer in force; every sender
 * (invitations, security alerts, letters, workflow e-mails) reads `current()` when it sends, and saving the
 * screen calls `reload()`, so a change needs no restart.
 *
 * Source, in order: the environment (CDE_SMTP_URL and CDE_SMTP_FROM both set: locked on the screen), the
 * settings saved on the screen (system_settings "mail.smtp", password encrypted with the installation's
 * secret key), else no mailer (letters are e-mailed by hand as .eml). The Privacy Centre's "SMTP"
 * connection (on/off) applies to either source, in outboundCall().
 */
import { z } from "zod";
import {
  SMTP_AUTH,
  SMTP_SECURITY,
  type SmtpSettingsDto,
  type SmtpSettingsFields,
  type SmtpSource,
} from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { getSetting, putSetting } from "../ai/settings.js";
import { decryptSecret, encryptSecret } from "../core/platform/secrets.js";
import { redactSecrets } from "../core/platform/error-ring.js";
import { connectionDisabled } from "../privacy/settings.js";
import { hostOf } from "../privacy/outbound.js";
import { mailerFromEnv, mailerFromSettings, type LetterMailer } from "../works/letter.js";
import { DEFAULT_LANGUAGE, msg, render, type Msg } from "../i18n/index.js";

export const SMTP_SETTINGS_KEY = "mail.smtp";

/** Connect and greeting time limits of the transport (a dead server must not hang a request or a job). */
const CONNECTION_TIMEOUT_MS = 15_000;
const SOCKET_TIMEOUT_MS = 60_000;

export interface StoredSmtp extends SmtpSettingsFields {
  /** aesgcm1:… (encryptSecret); null without a password. */
  passwordEnc: string | null;
}

export const SMTP_DEFAULTS: SmtpSettingsFields = {
  host: "",
  port: 587,
  security: "starttls",
  auth: "none",
  user: "",
  fromName: "",
  fromAddress: "",
  replyTo: "",
};

const t = (m: Msg) => render(DEFAULT_LANGUAGE, m);

// No CR/LF or other control characters: these values end up in mail headers.
const noControl = (v: string) => !/[\u0000-\u001f\u007f]/.test(v);
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^\[?[0-9A-Fa-f:.]+\]?$/;
const email = (m: Msg) => z.string().trim().max(200).pipe(z.email(t(m)));

export const smtpInputSchema = z
  .object({
    host: z.string().trim().max(253).regex(HOST, t(msg("admin:smtp.errors.host"))),
    port: z.number().int(t(msg("admin:smtp.errors.port"))).min(1, t(msg("admin:smtp.errors.port"))).max(65535, t(msg("admin:smtp.errors.port"))),
    security: z.enum(SMTP_SECURITY),
    auth: z.enum(SMTP_AUTH),
    user: z.string().trim().max(200).refine(noControl, t(msg("admin:smtp.errors.control"))),
    password: z.string().max(500).refine((v) => !/[\r\n]/.test(v), t(msg("admin:smtp.errors.control"))).optional(),
    fromName: z.string().trim().max(120).refine(noControl, t(msg("admin:smtp.errors.control"))),
    fromAddress: email(msg("admin:smtp.errors.fromAddress")),
    replyTo: z.union([z.literal(""), email(msg("admin:smtp.errors.replyTo"))]),
  })
  .strict();
export type SmtpInput = z.infer<typeof smtpInputSchema>;

/** `"Name" <address>`, or just the address. */
export function formatFrom(name: string, address: string): string {
  const n = name.trim().replace(/["\\\r\n]/g, "");
  return n ? `"${n}" <${address}>` : address;
}

export async function getStoredSmtp(db: Db): Promise<StoredSmtp | null> {
  const row = await getSetting<Partial<StoredSmtp> | null>(db, SMTP_SETTINGS_KEY, null);
  if (!row || typeof row.host !== "string") return null;
  return { ...SMTP_DEFAULTS, ...row, passwordEnc: row.passwordEnc ?? null };
}

/** Builds the transport; `password` is the plain text (never stored here). */
export function buildMailer(f: SmtpSettingsFields, password: string | null): LetterMailer {
  return mailerFromSettings({
    host: f.host,
    port: f.port,
    security: f.security,
    auth: f.auth === "password" && f.user ? { user: f.user, pass: password ?? "" } : null,
    from: formatFrom(f.fromName, f.fromAddress),
    replyTo: f.replyTo || undefined,
    timeouts: { connection: CONNECTION_TIMEOUT_MS, socket: SOCKET_TIMEOUT_MS },
  });
}

/** The fields of an environment URL ("smtps://user:pw@mail.local:465" → host, port, security, user) for the locked screen. */
export function fieldsFromEnv(env: NodeJS.ProcessEnv): (SmtpSettingsFields & { hasPassword: boolean }) | null {
  const url = env.CDE_SMTP_URL?.trim();
  const from = env.CDE_SMTP_FROM?.trim();
  if (!url || !from) return null;
  let u: URL | null = null;
  try {
    u = new URL(url);
  } catch {
    /* an unparsable URL still configures nodemailer's own parsing; show what we can */
  }
  const ssl = u?.protocol === "smtps:";
  const m = /^(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return {
    host: u?.hostname ?? hostOf(url),
    port: u?.port ? Number(u.port) : ssl ? 465 : 25,
    // Plain smtp:// URLs use STARTTLS when the server offers it; shown as such.
    security: ssl ? "ssl" : u?.searchParams.get("secure") === "true" ? "ssl" : "starttls",
    auth: u?.username ? "password" : "none",
    user: u ? decodeURIComponent(u.username) : "",
    fromName: m ? m[1]!.replace(/^"|"$/g, "") : "",
    fromAddress: m ? m[2]! : from,
    replyTo: "",
    hasPassword: !!u?.password,
  };
}

export class MailerHolder {
  private mailer: LetterMailer | null = null;
  private src: SmtpSource = "none";

  constructor(
    private readonly opts: {
      db: Db;
      secretKey: Buffer;
      env?: NodeJS.ProcessEnv;
      /** A mailer passed in (tests): it replaces environment and saved settings. */
      fixed?: LetterMailer | null;
      log?: (message: string, error?: unknown) => void;
    },
  ) {}

  /** The mailer in force now (null: no e-mail is sent). Call it when sending, never keep the result. */
  current(): LetterMailer | null {
    return this.mailer;
  }

  source(): SmtpSource {
    return this.src;
  }

  /** The environment decides (both variables set); the screen is read-only then. */
  envLocked(): boolean {
    const env = this.opts.env ?? process.env;
    return !!(env.CDE_SMTP_URL?.trim() && env.CDE_SMTP_FROM?.trim());
  }

  /** Reads environment and saved settings again and swaps the mailer. Never throws. */
  async reload(): Promise<void> {
    const old = this.mailer;
    try {
      const next = await this.build();
      this.mailer = next.mailer;
      this.src = next.src;
    } catch (err) {
      this.opts.log?.("SMTP settings could not be loaded; no e-mail is sent", redactSecrets(err instanceof Error ? err.message : String(err)));
      this.mailer = null;
      this.src = "none";
    }
    if (old && old !== this.mailer) (old.transport as { close?: () => void }).close?.();
  }

  private async build(): Promise<{ mailer: LetterMailer | null; src: SmtpSource }> {
    if (this.opts.fixed !== undefined) return { mailer: this.opts.fixed, src: this.opts.fixed ? "env" : "none" };
    const fromEnv = mailerFromEnv(this.opts.env ?? process.env);
    if (fromEnv) return { mailer: fromEnv, src: "env" };
    const stored = await getStoredSmtp(this.opts.db);
    if (!stored || !stored.host || !stored.fromAddress) return { mailer: null, src: "none" };
    const password = stored.auth === "password" && stored.passwordEnc ? decryptSecret(this.opts.secretKey, stored.passwordEnc) : null;
    return { mailer: buildMailer(stored, password), src: "settings" };
  }

  /** What the screen shows (no password). */
  async dto(): Promise<SmtpSettingsDto> {
    const env = this.envLocked() ? fieldsFromEnv(this.opts.env ?? process.env) : null;
    const stored = await getStoredSmtp(this.opts.db);
    const base = env ?? { ...SMTP_DEFAULTS, ...(stored ?? {}), hasPassword: !!stored?.passwordEnc };
    return {
      host: base.host,
      port: base.port,
      security: base.security,
      auth: base.auth,
      user: base.user,
      fromName: base.fromName,
      fromAddress: base.fromAddress,
      replyTo: base.replyTo,
      hasPassword: base.hasPassword,
      source: this.src,
      locked: !!env,
      configured: !!this.mailer,
      privacyEnabled: !connectionDisabled("smtp"),
    };
  }

  /** Saves the settings (password: undefined keeps, "" removes) and reloads. Not allowed while the environment decides. */
  async save(input: SmtpInput, userId: string): Promise<void> {
    const cur = await getStoredSmtp(this.opts.db);
    let passwordEnc = cur?.passwordEnc ?? null;
    if (input.password !== undefined) passwordEnc = input.password ? encryptSecret(this.opts.secretKey, input.password) : null;
    if (input.auth === "none") passwordEnc = null;
    const { password: _password, ...fields } = input;
    const next: StoredSmtp = { ...fields, user: input.auth === "none" ? "" : input.user, passwordEnc };
    await putSetting(this.opts.db, SMTP_SETTINGS_KEY, next, userId);
    await this.reload();
  }

  /** The stored password in plain text, for a test of unsaved fields (never returned to a client). */
  async storedPassword(): Promise<string | null> {
    const cur = await getStoredSmtp(this.opts.db);
    return cur?.passwordEnc ? decryptSecret(this.opts.secretKey, cur.passwordEnc) : null;
  }
}
