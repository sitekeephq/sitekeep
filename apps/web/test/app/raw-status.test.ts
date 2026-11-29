/**
 * One language and one format (#207 §3): no raw status keys ("open", "in_progress") on screen, dates and
 * decimals in the interface language (24.10.2026, 3,5).
 *
 * 1. JSX never renders a status-like field as text: `{issue.status}` shows "in_progress"; use the label
 *    tables (`label("issueStatus", issue.status)`) or `t(...)`. A line that really shows a code may carry
 *    the comment `raw-key-ok`.
 * 2. The Turkish locale has no snake_case values (a key pasted as its own text).
 * 3. Dates and numbers: `toLocaleDateString()` / `toLocaleString()` without a locale and `.toFixed()` in
 *    JSX text would show the browser's or the English format; use shared/lib/format.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSync } from "rolldown/utils";

const SRC = path.resolve(__dirname, "../../src");
const TR = path.join(SRC, "i18n/locales/tr");
const RAW_FIELDS = new Set(["status", "state", "priority", "kind", "category", "severity", "cdeStatus", "derivativeStatus", "suitability"]);

function* walk(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!p.endsWith(`${path.sep}locales`)) yield* walk(p);
    } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) yield p;
  }
}

type Node = { type: string; start: number; [k: string]: unknown };

function memberName(expr: Node | undefined): string | null {
  let e = expr;
  if (e?.type === "ChainExpression") e = e.expression as Node;
  if (e?.type === "TSNonNullExpression") e = e.expression as Node;
  if (e?.type !== "MemberExpression" || (e as { computed?: boolean }).computed) return null;
  return ((e.property as { name?: string })?.name as string) ?? null;
}

function scan() {
  const raw: string[] = [];
  const formats: string[] = [];
  for (const file of walk(SRC)) {
    const src = fs.readFileSync(file, "utf8");
    const lines = src.split("\n");
    const rel = path.relative(SRC, file);
    const line = (n: Node) => src.slice(0, n.start).split("\n").length;
    const ok = (n: Node) => lines[line(n) - 1]?.includes("raw-key-ok");
    const program = parseSync(file, src, { lang: file.endsWith(".tsx") ? "tsx" : "ts" }).program as unknown as Node;
    const visit = (node: unknown, parent: Node | null) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach((n) => visit(n, parent));
      const n = node as Node;
      if (typeof n.type !== "string") return;
      // {x.status} as a child of an element: shown as text.
      if (n.type === "JSXExpressionContainer" && (parent?.type === "JSXElement" || parent?.type === "JSXFragment")) {
        const name = memberName(n.expression as Node);
        if (name && RAW_FIELDS.has(name) && !ok(n)) raw.push(`${rel}:${line(n)}`);
        const e = n.expression as Node;
        if (e?.type === "CallExpression" && memberName(e.callee as Node) === "toFixed" && !ok(n)) formats.push(`${rel}:${line(n)} toFixed`);
      }
      if (n.type === "CallExpression") {
        const name = memberName(n.callee as Node);
        if ((name === "toLocaleDateString" || name === "toLocaleString" || name === "toLocaleTimeString") && !(n.arguments as unknown[]).length && !ok(n))
          formats.push(`${rel}:${line(n)} ${name}()`);
      }
      for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end") visit(n[k], n);
    };
    visit(program, null);
  }
  return { raw, formats };
}

function trValues(): [string, string][] {
  const out: [string, string][] = [];
  const flat = (o: unknown, prefix: string) => {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (typeof v === "string") out.push([prefix + k, v]);
      else if (v && typeof v === "object") flat(v, `${prefix}${k}.`);
    }
  };
  for (const f of fs.readdirSync(TR)) if (f.endsWith(".json") && f !== "meta.json") flat(JSON.parse(fs.readFileSync(path.join(TR, f), "utf8")), `${f}:`);
  return out;
}

describe("one language and one format (#207 §3)", () => {
  const { raw, formats } = scan();

  it("never renders a raw status key as text", () => {
    expect(raw).toEqual([]);
  });

  it("formats dates and decimals in the interface language", () => {
    expect(formats).toEqual([]);
  });

  it("has no snake_case key as a Turkish text", () => {
    const bad = trValues().filter(([, v]) => /^[a-z]+(_[a-z]+)+$/.test(v.trim()));
    expect(bad).toEqual([]);
  });
});
