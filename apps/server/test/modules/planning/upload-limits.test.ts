/** Hostile spreadsheets are refused by every table reader of the module, quickly. */
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { ZipFile } from "yazl";
import { evaluateFormula } from "@sitekeephq/sitekeep-ee-planning/internal/schedule/formula.js";
import { readXlsx } from "@sitekeephq/sitekeep-ee-planning/internal/schedule/xlsx.js";
import { readWorkbook } from "@sitekeephq/sitekeep-ee-planning/internal/schedule/workbook.js";

async function zip(parts: Record<string, string>): Promise<Buffer> {
  const z = new ZipFile();
  for (const [name, xml] of Object.entries(parts)) z.addBuffer(Buffer.from(xml), name);
  z.end();
  const chunks: Buffer[] = [];
  for await (const c of z.outputStream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

const workbook = (sheet: string) =>
  zip({
    "xl/workbook.xml": `<workbook><sheets><sheet name="A" sheetId="1"/></sheets></workbook>`,
    "xl/worksheets/sheet1.xml": `<worksheet>${sheet}</worksheet>`,
  });
const data = (rows: string) => workbook(`<sheetData>${rows}</sheetData>`);

function quickly(f: () => unknown) {
  const start = Date.now();
  expect(f).toThrow();
  expect(Date.now() - start).toBeLessThan(3000);
}

describe("upload limits", () => {
  it("programme import: refuses columns, rows and padding beyond the limits", async () => {
    for (const rows of [
      `<row><c r="BAAAAA1"><v>1</v></c></row>`.repeat(200),
      `<row r="2000000000"><c><v>1</v></c></row>`,
      `<row><c r="XFD1"><v>1</v></c></row>`.repeat(1000),
    ]) {
      const buf = await data(rows);
      quickly(() => readXlsx(buf));
    }
  });

  it("programme import: refuses formulas over huge ranges", () => {
    quickly(() => evaluateFormula("SUM(A1:XFD1048576)", () => 1));
    quickly(() => evaluateFormula(`1${"+1".repeat(10_000)}`, () => 1));
  });

  it("item tables: refuses large ranges, linked ranges and other formats", async () => {
    const bombs = [
      await data(`<row r="200"><c r="XFD200"><v>1</v></c></row>`),
      await workbook(`<sheetData/><hyperlinks><hyperlink ref="A1:XFD1048576" location="A1"/></hyperlinks>`),
      await zip({ "content.xml": "<a/>" }),
    ];
    for (const b of bombs) quickly(() => readWorkbook("a.xlsx", b));
    quickly(() => readWorkbook("a.csv", Buffer.from(`${",".repeat(20_000)}x\n${"1\n".repeat(20_000)}`)));
    quickly(() => readWorkbook("a.csv", Buffer.from("<table><tr><td colspan=1000000000>1</td></tr></table>")));
  });

  it("item tables: reads ordinary files, without the range only formatting gives them", () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([["Code", "Name"], ["A", "b"]]);
    ws["!ref"] = "A1:XFD3";
    XLSX.utils.book_append_sheet(wb, ws, "S");
    for (const bookType of ["xlsx", "xls"] as const) {
      const read = readWorkbook(`a.${bookType}`, XLSX.write(wb, { type: "buffer", bookType }));
      expect(XLSX.utils.sheet_to_json(read.Sheets.S!, { header: 1 })).toEqual([["Code", "Name"], ["A", "b"]]);
    }
  });
});
