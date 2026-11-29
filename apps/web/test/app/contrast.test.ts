/**
 * Colour contrast of the theme tokens (#207 §9): text on the page and card backgrounds keeps WCAG AA
 * (4.5:1 for text, 3:1 for the primary colour as a control border / large text), in the light and in
 * the dark theme.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");

function tokens(file: string, selector: string): Record<string, string> {
  const css = fs.readFileSync(path.join(SRC, file), "utf8");
  const at = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2];
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const THEMES = {
  light: tokens("theme.css", ":root {"),
  dark: { ...tokens("theme.css", ":root {"), ...tokens("theme-dark.css", ':root[data-theme="dark"]') },
};

describe.each(Object.entries(THEMES))("contrast, %s theme", (_name, t) => {
  it.each(["text", "text-2", "muted"])("--%s on --bg, --surface and --surface-2 is at least 4.5:1", (fg) => {
    for (const bg of ["bg", "surface", "surface-2"]) expect(contrast(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["danger", "danger-soft"],
    ["ok", "ok-soft"],
    ["warn", "warn-soft"],
    ["primary", "primary-soft"],
  ])("--%s on --%s (badges, notes) is at least 4.5:1", (fg, bg) => {
    expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it("primary buttons: --on-primary on --primary is at least 4.5:1, --primary on --surface at least 3:1", () => {
    expect(contrast(t["on-primary"], t.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.primary, t.surface)).toBeGreaterThanOrEqual(3);
  });
});
