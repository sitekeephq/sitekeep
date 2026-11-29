/**
 * Plain sentences with a suggested fix for technical error texts (#207 §5): "Autodesk OAuth 401: …"
 * becomes "Autodesk bağlantısı reddedildi. Yöneticiden Forma ayarlarını kontrol etmesini isteyin."
 * The server already answers most errors in the user's language; only texts that look technical
 * (status codes, OAuth, socket errors, stack-like English) are replaced, so a good sentence from the
 * server is never lost. The original text stays on ApiError.technical for support.
 */
import { i18n } from "../../i18n/instance";

type Rule = { test: RegExp; key: string };

/** Known technical texts, most specific first. Keys under common:errors.friendly. */
const RULES: Rule[] = [
  { test: /\b(autodesk|aps|acc|forma|bim ?360)\b[^]*\b(oauth|401|unauthori[sz]ed|invalid_grant|invalid_client|token)\b|\b(oauth|invalid_grant)\b[^]*\b(autodesk|aps|acc|forma)\b/i, key: "autodeskRejected" },
  { test: /\b(autodesk|aps|acc|forma|bim ?360)\b[^]*\b403\b|\b403\b[^]*\b(autodesk|aps|acc|forma)\b/i, key: "autodeskForbidden" },
  { test: /\b(autodesk|aps|acc|forma)\b[^]*\b(429|rate limit|too many)\b/i, key: "autodeskBusy" },
  { test: /\b(smtp|eauth|535|mail server)\b/i, key: "mailRejected" },
  { test: /\b(invalid_grant|invalid_client|oauth)\b/i, key: "oauthRejected" },
  { test: /\b(econnrefused|enotfound|etimedout|econnreset|eai_again|socket hang up|getaddrinfo)\b/i, key: "serviceUnreachable" },
  { test: /\b(failed to fetch|networkerror|load failed|network request failed)\b/i, key: "network" },
  { test: /\b(payload too large|request entity too large|file too large)\b/i, key: "tooLarge" },
  { test: /\b(unexpected token|is not valid json|json\.parse|cannot read propert|undefined is not|null is not)\b/i, key: "server" },
];

/** By HTTP status, when the text gives nothing better. */
const BY_STATUS: Record<number, string> = {
  401: "sessionExpired",
  403: "forbidden",
  404: "notFound",
  409: "conflict",
  413: "tooLarge",
  423: "locked",
  429: "tooMany",
  500: "server",
  502: "serverUnavailable",
  503: "serverUnavailable",
  504: "serverUnavailable",
};

/** A text a person cannot act on: a bare status, English jargon, codes. */
export function looksTechnical(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  if (/^HTTP \d{3}$/i.test(s)) return true;
  if (/^[A-Z_]{3,}$/.test(s)) return true; // NOT_FOUND
  // Status phrases of HTTP servers and proxies.
  if (/^(internal server error|bad gateway|service unavailable|gateway time-?out|not found|forbidden|unauthori[sz]ed|bad request|conflict|too many requests)\.?$/i.test(s)) return true;
  if (/^[a-z]+(_[a-z]+)+$/.test(s)) return true; // invalid_grant, password_change_required
  return RULES.some((r) => r.test.test(s));
}

function say(key: string): string {
  return i18n.t(`common:errors.friendly.${key}` as never) as string;
}

/**
 * The sentence to show for an error answer. `raw` is the server's text (or "HTTP 500").
 * Returns raw when it is already a sentence for people.
 */
export function friendlyMessage(status: number, raw: string): string {
  const rule = RULES.find((r) => r.test.test(raw));
  if (rule) return say(rule.key);
  if (!looksTechnical(raw)) return raw;
  const byStatus = BY_STATUS[status] ?? (status >= 500 ? "server" : null);
  return byStatus ? say(byStatus) : i18n.t("common:errors.generic");
}

/** The sentence for an error thrown before any answer (no connection, blocked request). */
export function friendlyNetworkMessage(raw: string): string {
  const rule = RULES.find((r) => r.test.test(raw));
  return say(rule?.key ?? "network");
}
