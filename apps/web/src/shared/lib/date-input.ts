/**
 * Text of a date field in the interface language (DateInput). A browser `type="date"` field shows
 * its date in the browser's or the operating system's format ("dd.mm.yyyy" on a Turkish Mac), not
 * in the interface language, so the same page showed "05/01/2026" next to "05.01.2026".
 */
import { intlLocale } from "./format";

type Field = "day" | "month" | "year";

/** Order of day, month and year and the separator in `locale` ("en-GB": d/m/y "/", "tr-TR": d.m.y "."). */
export function dateLayout(locale = intlLocale()): { order: Field[]; separator: string } {
  const parts = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).formatToParts(
    new Date(Date.UTC(2026, 0, 5)),
  );
  const order = parts.filter((p) => p.type === "day" || p.type === "month" || p.type === "year").map((p) => p.type as Field);
  const separator = parts.find((p) => p.type === "literal")?.value.trim() || "/";
  return order.length === 3 ? { order, separator } : { order: ["day", "month", "year"], separator: "/" };
}

/** "2026-01-05" → "05/01/2026" (en-GB), "05.01.2026" (tr-TR); anything else → "". */
export function dateText(ymd: string | null | undefined, locale = intlLocale()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd ?? "");
  if (!m) return "";
  const { order, separator } = dateLayout(locale);
  const v: Record<Field, string> = { year: m[1], month: m[2], day: m[3] };
  return order.map((f) => v[f]).join(separator);
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A typed date as "YYYY-MM-DD": in the locale's order with any separator ("5/1/2026", "05.01.26",
 * "05-01-2026") or ISO ("2026-01-05"). "" when empty, null when not (yet) a real date.
 */
export function parseDateText(text: string, locale = intlLocale()): string | null {
  const s = text.trim();
  if (!s) return "";
  const nums = s.split(/[^0-9]+/).filter(Boolean);
  if (nums.length !== 3) return null;
  let v: Record<Field, string>;
  if (nums[0].length === 4) v = { year: nums[0], month: nums[1], day: nums[2] };
  else {
    const { order } = dateLayout(locale);
    v = { [order[0]]: nums[0], [order[1]]: nums[1], [order[2]]: nums[2] } as Record<Field, string>;
  }
  if (v.year.length !== 2 && v.year.length !== 4) return null;
  const year = v.year.length === 2 ? 2000 + Number(v.year) : Number(v.year);
  const month = Number(v.month);
  const day = Number(v.day);
  if (year < 1000 || month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}
