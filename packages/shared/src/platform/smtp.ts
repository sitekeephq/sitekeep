/** SMTP settings (Administration → E-mail, apps/server/src/mail). The password is never part of a DTO. */
export const SMTP_SECURITY = ["none", "starttls", "ssl"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

export const SMTP_AUTH = ["none", "password"] as const;
export type SmtpAuth = (typeof SMTP_AUTH)[number];

/** Where the mail settings in force come from: the environment (locked), this screen, or nowhere. */
export type SmtpSource = "env" | "settings" | "none";

export interface SmtpSettingsFields {
  host: string;
  port: number;
  security: SmtpSecurity;
  auth: SmtpAuth;
  user: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
}

export interface SmtpSettingsDto extends SmtpSettingsFields {
  source: SmtpSource;
  /** True when CDE_SMTP_URL / CDE_SMTP_FROM decide: the fields are read-only. */
  locked: boolean;
  /** A password is stored (or in the environment URL); its value is never returned. */
  hasPassword: boolean;
  /** Mail can be sent now (a mailer is in force). */
  configured: boolean;
  /** The "SMTP" connection in the Privacy Centre is on. */
  privacyEnabled: boolean;
}

/** Body of PUT /admin/smtp. `password`: undefined keeps the stored one, "" removes it, text replaces it. */
export interface SmtpSettingsInput extends SmtpSettingsFields {
  password?: string;
}

export interface SmtpTestResultDto {
  ok: boolean;
  /** SMTP server answer or connection error, redacted; set when ok is false. */
  error: string | null;
  durationMs: number;
}
