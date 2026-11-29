/**
 * Decimals typed by the user (#307): "2,5" and "2.5" both mean 2.5 whatever the interface language,
 * so a Turkish user can type the comma and a copied "2.5" still works.
 */
import { formatNumber } from "./format";

/**
 * "2,5" / "2.5" → 2.5; with both separators the last one is the decimal ("1.234,5" / "1,234.5").
 * Spaces are ignored. Null when empty or not a number.
 */
export function parseDecimal(text: string): number | null {
  let s = text.trim().replace(/[\s ]/g, "");
  if (!s) return null;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (comma >= 0) s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A stored number as input text: the interface language's separator, no thousands grouping ("1234,5"). */
export function decimalText(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : formatNumber(value, { useGrouping: false, maximumFractionDigits: 10 });
}
