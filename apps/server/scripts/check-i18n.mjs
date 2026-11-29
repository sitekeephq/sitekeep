// Finds Turkish text written in server code instead of the translation files
// (docs/architecture/i18n.md §8): every string or template literal with a Turkish letter.
//
// Not checked: src/i18n/locales, src/dev and src/scripts (demo data, developer tools), src/db (schema, seeds).
// Text that must stay Turkish on purpose is marked:
//   - a line ending with the comment `i18n-ok: <reason>` (an AI prompt, a regex for Turkish input,
//     a default name stored as data, a log line);
//   - a whole file with `// i18n-ok-file: <reason>` in its first lines (a prompt library, demo data).
// The `*_LABELS_TR` tables of packages/shared are skipped: they are the Turkish enum labels (§5).
// A marker without a reason is itself a finding; every text a marker lets through is listed in
// the output (CI), with its reason (#289).
//
// Run: npm test -w @sitekeep/server (test/i18n/i18n.test.ts) or node apps/server/scripts/check-i18n.mjs [dir]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "rolldown/utils"; // oxc parser, shipped with Vite (root node_modules)

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_SRC = path.resolve(here, "../src");
const SKIP_DIRS = new Set(["locales", "dev", "db", "scripts"]);
const SKIP_NODES = new Set(["ImportDeclaration", "ExportAllDeclaration", "ImportExpression", "TSTypeAnnotation", "TSTypeAliasDeclaration", "TSInterfaceDeclaration", "TSLiteralType"]);
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(p);
    } else if (/\.ts$/.test(e.name) && !e.name.endsWith(".d.ts")) yield p;
  }
}

/** The `i18n-ok` marker of a line: null without one; `reason` empty when it gives none. */
export function i18nMarker(line) {
  const m = /i18n-ok(?!-file)(?::\s*(.*))?/.exec(line ?? "");
  if (!m) return null;
  return { reason: (m[1] ?? "").replace(/\s*\*\/.*$/, "").trim() };
}

function checkFile(file, root) {
  const src = fs.readFileSync(file, "utf8");
  const rel = path.relative(root, file).replace(/\\/g, "/");
  const fileMark = /^\s*\/\/ i18n-ok-file:\s*(.*)$/m.exec(src.split("\n").slice(0, 15).join("\n"));
  if (fileMark?.[1]?.trim()) return { problems: [], marked: [`${rel}  whole file  (${fileMark[1].trim()})`] };
  if (fileMark) return { problems: [`${rel}  i18n-ok-file without a reason ("i18n-ok-file: <reason>")`], marked: [] };
  const lines = src.split("\n");
  let ast;
  try {
    ast = parseSync(file, src, { lang: "ts" }).program;
  } catch (e) {
    return { problems: [`${rel}: could not parse (${e.message})`], marked: [] };
  }
  const problems = [];
  const marked = [];
  const reasonless = new Set();
  const report = (node, text) => {
    const line = src.slice(0, node.start).split("\n").length;
    const shown = `"${text.trim().replace(/\s+/g, " ").slice(0, 90)}"`;
    const marker = i18nMarker(lines[line - 1]);
    if (marker?.reason) {
      marked.push(`${rel}:${line}  ${shown}  (${marker.reason})`);
      return;
    }
    if (marker) {
      if (!reasonless.has(line)) problems.push(`${rel}:${line}  i18n-ok without a reason ("i18n-ok: <reason>")`);
      reasonless.add(line);
      return;
    }
    problems.push(`${rel}:${line}  ${shown}`);
  };
  const visit = (node, parent, key) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, parent, key));
    if (typeof node.type !== "string" || SKIP_NODES.has(node.type)) return;
    // The shared *_LABELS_TR tables are the Turkish source of the enum labels (i18n.md §5).
    if (node.type === "VariableDeclarator" && /_LABELS?_TR$/.test(node.id?.name ?? "")) return;
    if (node.type === "Literal") {
      const objectKey = key === "key" && (parent?.type === "Property" || parent?.type === "PropertyDefinition");
      if (typeof node.value === "string" && !objectKey && TURKISH.test(node.value)) report(node, node.value);
      return;
    }
    if (node.type === "TemplateElement") {
      const text = node.value?.cooked ?? node.value?.raw ?? "";
      if (TURKISH.test(text)) report(node, text);
      return;
    }
    for (const k of Object.keys(node)) if (k !== "type" && k !== "start" && k !== "end" && node[k] && typeof node[k] === "object") visit(node[k], node, k);
  };
  visit(ast, null, null);
  // A marker gives its reason even where nothing needs it yet.
  lines.forEach((text, i) => {
    const marker = i18nMarker(text);
    if (marker && !marker.reason && !reasonless.has(i + 1)) problems.push(`${rel}:${i + 1}  i18n-ok without a reason ("i18n-ok: <reason>")`);
  });
  return { problems, marked };
}

/** `problems`: Turkish texts to move to the locales; `marked`: texts an `i18n-ok: <reason>` lets through. */
export function findServerTexts(root = SERVER_SRC) {
  const problems = [];
  const marked = [];
  let files = 0;
  for (const file of walk(root)) {
    files++;
    const r = checkFile(file, root);
    problems.push(...r.problems);
    marked.push(...r.marked);
  }
  return { files, problems, marked };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { files, problems, marked } = findServerTexts(path.resolve(process.argv[2] ?? SERVER_SRC));
  // Every text let through by a marker, so a review (and CI's log) sees what stays Turkish.
  console.log(`i18n: ${marked.length} marked line(s) (i18n-ok: <reason>):`);
  for (const m of marked) console.log(`  ${m}`);
  if (problems.length) {
    console.error(`Turkish text in server code (${problems.length}); see docs/architecture/i18n.md §8:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`i18n: ${files} server files scanned, no Turkish text in code.`);
}
