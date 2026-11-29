/**
 * Texts stored with background job results (worker threads in jobs/, the jobs of modules): a key
 * and its parameters instead of a sentence, so the reader's language is used when the result is
 * shown (#289). Format: "⁣<key>⁤<URI-encoded JSON parameters>⁣", where the key is a full
 * MsgKey ("coordination:jobs.testDeleted") or a key of the "jobs" namespace ("clash.timeLimit").
 * Worker threads import no local modules: they write the same format by hand. A stored text may
 * hold several of them and plain text around them; plain text (older results) passes as stored.
 */
import { DEFAULT_LANGUAGE, intlLocale, msg, render, type MsgKey } from "../i18n/index.js";

const JOB_TEXT_RE = /⁣([\w.:]+)⁤([^⁣]*)⁣/g;

/** Parameters of a stored text: strings (may hold stored texts themselves) and numbers. */
export type StoredTextParams = Record<string, string | number>;

/** A text to store (a run's error, an item's result): rendered when read with renderStoredText. */
export function storedText(key: MsgKey, params: StoredTextParams = {}): string {
  return `⁣${key}⁤${encodeURIComponent(JSON.stringify(params))}⁣`;
}

/**
 * A stored text in `lang`. Numbers are written in the language's format ("20.000" / "20,000"),
 * except `count`, which picks the plural form.
 */
export function renderStoredText(stored: string, lang: string): string;
export function renderStoredText(stored: string | null, lang: string): string | null;
export function renderStoredText(stored: string | null | undefined, lang: string): string | null | undefined;
export function renderStoredText(stored: string | null | undefined, lang: string): string | null | undefined {
  if (!stored || !stored.includes("⁣")) return stored;
  return stored.replace(JOB_TEXT_RE, (all, key: string, encoded: string) => {
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(decodeURIComponent(encoded)) as Record<string, unknown>;
    } catch {
      return all;
    }
    const shown: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(params))
      shown[k] =
        typeof v === "string" ? renderStoredText(v, lang) : typeof v === "number" ? (k === "count" ? v : v.toLocaleString(intlLocale(lang))) : String(v);
    return render(lang, msg((key.includes(":") ? key : `jobs:${key}`) as MsgKey, shown));
  });
}

/**
 * The error of a failed job as stored with its result (a column of up to `max` characters): its
 * message as is (stored texts stay keys), or, when longer, rendered in the installation's language
 * and cut, so a cut never breaks a stored text.
 */
export function storableJobError(err: unknown, max = 1000): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length <= max ? message : renderStoredText(message, DEFAULT_LANGUAGE).slice(0, max);
}
