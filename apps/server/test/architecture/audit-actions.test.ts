/**
 * Every audit action has a readable label in both languages (docs/features/AUDIT_LOG.md#labels).
 *
 * The audit log pages (project audit log, security log, file history) show `projectSettings:activity.events.<action>`;
 * an action without an entry reads as its raw key. This test collects the action strings written by the core
 * (apps/server/src) and by the installed modules (node_modules/@sitekeephq/sitekeep-ee-*, published minified; a
 * Community build has none) and fails for each one that lacks an English or Turkish label.
 *
 * What the scan sees:
 *  - `action: "a.b"` and ternaries such as `action: x ? "a.b" : "a.c"` in audit calls;
 *  - in a file whose `action:` is a variable or helper parameter (`const action = ...; audit(db, { action })`,
 *    `auditSession(s, "opencde.x")`), every `group.name` literal whose group also appears in an `action:` literal of
 *    the same package. This can over-collect (a label asked for something that is not an action); then add the
 *    label anyway or list the string in NOT_ACTIONS below.
 * What it cannot see: actions built from data at run time. The known template literals are listed in
 * DYNAMIC_ACTIONS and the test fails when a new template literal appears that is not registered there.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const serverSrc = path.join(root, "apps/server/src");
const locales = path.join(root, "apps/web/src/i18n/locales");

/** Template literals in `action:` and the values their placeholders take. Keep in step with the source. */
const DYNAMIC_ACTIONS: Record<string, string[]> = {
  "auth.${id.kind}_login": ["auth.oidc_login", "auth.saml_login"],
  "auth.${c.provider}_login": ["auth.oidc_login", "auth.saml_login"],
  "oauth.${endpoint}_failed": ["oauth.token_failed", "oauth.revoke_failed"],
  "work.${kind}": ["work.archived", "work.cancelled", "work.reopened"],
};

/** Dotted literals the same-file heuristic picks up that are not audit actions. */
// Settings keys that live in files with a variable `action:` (security alerts, developer registry).
const NOT_ACTIONS = new Set<string>(["security.alerts", "security.alerts.cursor", "dev.registry"]);

const DOTTED = /^[a-z][a-z_0-9]*(\.[a-z_0-9]+)+$/;

function files(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!/^(node_modules|test|tests|__tests__)$/.test(e.name)) files(p, ext, out);
    } else if (ext.test(e.name) && !/\.(test|d)\.(ts|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** String literals of the expression starting at `i`, up to the `,` / `}` / `)` that ends it. */
function expression(s: string, i: number): { lits: string[]; templates: string[]; ident: boolean } {
  const lits: string[] = [];
  const templates: string[] = [];
  let depth = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (s[j] !== c) j += s[j] === "\\" ? 2 : 1;
      const text = s.slice(i + 1, j);
      if (c === "`" && text.includes("${")) templates.push(text);
      else lits.push(text);
      i = j;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if ((c === "," || c === ";") && depth === 0) break;
  }
  return { lits, templates, ident: !lits.length && !templates.length };
}

interface Found {
  actions: Map<string, string>;
  templates: Map<string, string>;
}

function collect(sources: string[], base: string): Found {
  const actions = new Map<string, string>();
  const templates = new Map<string, string>();
  const variable: { file: string; text: string }[] = [];
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    const rel = path.relative(base, file);
    let isVariable = false;
    for (const m of text.matchAll(/\baction:\s*(?=\S)/g)) {
      const e = expression(text, m.index + m[0].length);
      for (const l of e.lits) if (DOTTED.test(l)) actions.set(l, rel);
      for (const t of e.templates) templates.set(t, rel);
      if (e.ident) isVariable = true;
    }
    if (isVariable) variable.push({ file: rel, text });
  }
  const groups = new Set([...actions.keys()].map((a) => a.split(".")[0]));
  for (const v of variable)
    for (const m of v.text.matchAll(/["']([a-z][a-z_0-9]*\.[a-z_0-9]+(?:\.[a-z_0-9]+)?)["']/g))
      if (groups.has(m[1].split(".")[0]) && !NOT_ACTIONS.has(m[1])) actions.set(m[1], v.file);
  return { actions, templates };
}

function labelOf(events: Record<string, unknown>, action: string): unknown {
  let node: unknown = events;
  for (const part of action.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const load = (lang: string) => JSON.parse(readFileSync(path.join(locales, lang, "projectSettings.json"), "utf8")).activity.events as Record<string, unknown>;

/** The core's sources and each installed module package's published server build. */
function sourceSets(): { name: string; found: Found }[] {
  const sets = [{ name: "core", found: collect(files(serverSrc, /\.ts$/), serverSrc) }];
  const modules = path.join(root, "node_modules/@sitekeephq");
  if (existsSync(modules))
    for (const d of readdirSync(modules).filter((n) => /^sitekeep-ee-/.test(n))) {
      const dist = path.join(modules, d, "dist/server");
      if (existsSync(dist)) sets.push({ name: d, found: collect(files(dist, /\.js$/), dist) });
    }
  return sets;
}

describe("audit action labels", () => {
  const sets = sourceSets();
  const all = new Map<string, string>();
  for (const s of sets) for (const [a, f] of s.found.actions) all.set(a, `${s.name}: ${f}`);
  for (const list of Object.values(DYNAMIC_ACTIONS)) for (const a of list) all.set(a, "dynamic");

  it("finds the core's actions (the scan itself works)", () => {
    expect(sets[0].found.actions.size).toBeGreaterThan(150);
    expect(all.has("file.uploaded")).toBe(true);
  });

  it("registers every template-literal action", () => {
    const unknown = sets.flatMap((s) => [...s.found.templates].filter(([t]) => !DYNAMIC_ACTIONS[t]).map(([t, f]) => `${t} (${s.name}: ${f})`));
    expect(unknown, "add the values to DYNAMIC_ACTIONS").toEqual([]);
  });

  for (const lang of ["en", "tr"]) {
    it(`labels every action in ${lang}`, () => {
      const events = load(lang);
      const missing = [...all].filter(([a]) => typeof labelOf(events, a) !== "string").map(([a, f]) => `${a}  (${f})`);
      expect(missing, `actions without a ${lang} label in apps/web/src/i18n/locales/${lang}/projectSettings.json activity.events`).toEqual([]);
    });
  }
});
