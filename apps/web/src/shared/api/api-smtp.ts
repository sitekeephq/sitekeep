/** API client for Administration → E-mail (SMTP). The password is only ever sent, never returned. */
import type { SmtpSettingsDto, SmtpSettingsInput, SmtpTestResultDto } from "@sitekeep/shared";
import { get, post, put } from "./client";

export const smtpApi = {
  get: () => get<SmtpSettingsDto>("/admin/smtp"),
  save: (input: SmtpSettingsInput) => put<SmtpSettingsDto>("/admin/smtp", input),
  /** `config`: the form's values, to test before saving (no password typed: the stored one). */
  test: (to: string, config?: SmtpSettingsInput) => post<SmtpTestResultDto>("/admin/smtp/test", config ? { to, config } : { to }),
};
