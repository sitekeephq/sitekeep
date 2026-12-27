/**
 * Readers for the non-PDF comparisons, without new dependencies (the zip reader of core/formats/xlsx.ts):
 *   XLSX  every worksheet as rows of strings (shared / inline strings, cached formula values)
 *   CSV   delimiter detected (; , tab), quoted fields
 *   DOCX  paragraphs of word/document.xml (tables give one paragraph per cell)
 *   text  lines
 */
import { DEFAULT_LANGUAGE, msg, render } from "../i18n/index.js";
import { rowCells, sharedStrings, unzipEntries, XLSX_MAX_ROWS } from "../core/formats/xlsx.js";
import { xmlElements } from "../core/formats/xml.js";
import { badRequest } from "../core/platform/http.js";
import type { TextUnit } from "./text-diff.js";

const unesc = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

const MAX_ROWS = 50_000;
/** Cells of one workbook, all sheets and padding included. */
const MAX_CELLS = 5_000_000;
const MAX_SHEETS = 1_000;

const tooLarge = () => badRequest(msg("works:errors.xlsxTooLarge"));

/** Every worksheet in workbook order. */
export function readWorkbook(buf: Buffer): { name: string; rows: string[][] }[] {
  const files = unzipEntries(buf, 200 * 1024 * 1024);
  const strings = sharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "");
  const workbook = files.get("xl/workbook.xml")?.toString("utf8") ?? "";
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  const target = new Map<string, string>();
  for (const rel of xmlElements(rels, "Relationship")) {
    const id = /\bId="([^"]+)"/.exec(rel.attrs)?.[1];
    const t = /\bTarget="([^"]+)"/.exec(rel.attrs)?.[1];
    if (id && t) target.set(id, t.replace(/^\/?xl\//, "").replace(/^\//, ""));
  }
  const sheets: { name: string; path: string }[] = [];
  const listed = new Set<string>();
  for (const sheet of xmlElements(workbook, "sheet")) {
    const name = unesc(/\bname="([^"]*)"/.exec(sheet.attrs)?.[1] ?? `Sayfa${sheets.length + 1}`); // i18n-ok: fallback sheet name, matched between versions
    const rid = /\br:id="([^"]+)"/.exec(sheet.attrs)?.[1];
    const t = rid ? target.get(rid) : undefined;
    // A part is one sheet: listing it again would only repeat the work.
    if (!t || listed.has(t)) continue;
    listed.add(t);
    sheets.push({ name, path: `xl/${t}` });
  }
  if (!sheets.length) {
    // No workbook part: take the worksheet files in number order.
    const paths = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
    paths.sort((x, y) => Number(/\d+/.exec(x)![0]) - Number(/\d+/.exec(y)![0]));
    paths.forEach((p, i) => sheets.push({ name: `Sayfa${i + 1}`, path: p })); // i18n-ok: fallback sheet name, matched between versions
  }
  if (!sheets.length) throw new Error(render(DEFAULT_LANGUAGE, msg("doccompare:errors.xlsxNoSheets")));
  if (sheets.length > MAX_SHEETS) throw tooLarge();
  const budget = { cells: MAX_CELLS };
  return sheets.map((s) => ({ name: s.name, rows: sheetRows(files.get(s.path)?.toString("utf8") ?? "", strings, budget) }));
}

function sheetRows(xml: string, strings: string[], budget: { cells: number }): string[][] {
  const rows: string[][] = [];
  for (const row of xmlElements(xml, "row")) {
    const rAttr = /\br="(\d+)"/.exec(row.attrs)?.[1];
    const rowIndex = rAttr ? Number(rAttr) - 1 : rows.length;
    if (rowIndex >= XLSX_MAX_ROWS) throw tooLarge();
    if (rowIndex >= MAX_ROWS) break;
    while (rows.length < rowIndex) rows.push([]);
    rows[rowIndex] = rowCells(row.inner ?? "", strings, budget, tooLarge);
  }
  return rows;
}

/** CSV / TSV rows; the delimiter is the most frequent of ; , tab on the first line. */
export function readCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, "");
  const first = body.split(/\r?\n/, 1)[0] ?? "";
  const counts: [string, number][] = [";", ",", "\t"].map((d) => [d, first.split(d).length - 1]);
  counts.sort((x, y) => y[1] - x[1]);
  const delim = counts[0]![1] > 0 ? counts[0]![0] : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= MAX_ROWS) break;
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Paragraphs of a DOCX (body text, tables cell by cell), empty paragraphs dropped. */
export function docxUnits(buf: Buffer): TextUnit[] {
  const files = unzipEntries(buf, 200 * 1024 * 1024);
  const xml = files.get("word/document.xml")?.toString("utf8");
  if (xml === undefined) throw new Error(render(DEFAULT_LANGUAGE, msg("doccompare:errors.docxInvalid")));
  const out: TextUnit[] = [];
  for (const p of xmlElements(xml, "w:p")) {
    const inner = (p.inner ?? "").replace(/<w:tab\/>/g, "<w:t>\t</w:t>").replace(/<w:br\/>/g, "<w:t> </w:t>");
    const text = [...xmlElements(inner, "w:t")]
      .map((x) => unesc(x.inner ?? ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (text) out.push({ text, page: 1 });
  }
  return out;
}

/** Non-empty lines of a text file. */
export function textUnits(text: string): TextUnit[] {
  return text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .map((l) => ({ text: l.trim(), page: 1 }));
}
