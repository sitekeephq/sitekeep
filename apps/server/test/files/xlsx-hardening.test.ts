/**
 * Hostile office files: oversized cell and row references, lying zip headers and unclosed XML are
 * refused (or read) quickly, without filling the heap.
 */
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readXlsx, unzipEntries, writeXlsx } from "../../src/core/formats/xlsx.js";
import { parseXml } from "../../src/core/formats/xml.js";
import { readZip } from "../../src/core/formats/zip.js";
import { docxUnits, readWorkbook } from "../../src/doccompare/office.js";

// Error texts are in the installation language.
const TOO_LARGE = /too large|çok büyük/i;
const CORRUPT = /corrupt|bozuk/i;

interface Entry {
  name: string;
  content: string | Buffer;
  /** Uncompressed size written to the directory (default: the real one). */
  declared?: number;
}

function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const dirs: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const content = Buffer.from(e.content);
    const data = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(e.declared ?? content.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    dirs.push(dir, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(dirs);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const sheet = (xml: string) => zip([{ name: "xl/worksheets/sheet1.xml", content: xml }]);
const cell = (ref: string) => `<row><c r="${ref}"><v>1</v></c></row>`;

/** Runs `f` and checks that it was fast and kept little. */
function cheap(f: () => unknown) {
  const heap = process.memoryUsage().heapUsed;
  const start = Date.now();
  f();
  expect(Date.now() - start).toBeLessThan(3000);
  expect(process.memoryUsage().heapUsed - heap).toBeLessThan(300 * 1024 * 1024);
}

describe("hostile office files", () => {
  const readers = [
    ["register reader", readXlsx],
    ["comparison reader", readWorkbook],
  ] as const;

  for (const [label, read] of readers) {
    it(`${label}: refuses columns and rows beyond the sheet`, () => {
      for (const xml of [
        cell("BAAAAA1").repeat(200),
        cell("XFE1"),
        cell(`${"Z".repeat(100_000)}1`),
        cell("A2000000000"),
        `<row r="2000000000"><c><v>1</v></c></row>`,
      ])
        cheap(() => expect(() => read(sheet(xml))).toThrow(TOO_LARGE));
    });

    it(`${label}: bounds the cells padding can produce`, () => {
      cheap(() => expect(() => read(sheet(cell("XFD1").repeat(100_000)))).toThrow(TOO_LARGE));
    });

    it(`${label}: reads unclosed elements in one pass`, () => {
      for (const open of ["<row>", "<c >", "<row><c><v></c></row>", "<si>"]) cheap(() => read(sheet(open.repeat(200_000))));
    });
  }

  it("takes the last column of a sheet", () => {
    const [row] = readXlsx(sheet(cell("XFD1")));
    expect(row).toHaveLength(16_384);
    expect(row!.at(-1)).toBe("1");
  });

  it("refuses entries that are not the size they declare", () => {
    const bomb = zip([{ name: "xl/worksheets/sheet1.xml", content: Buffer.alloc(100 * 1024 * 1024), declared: 100 }]);
    cheap(() => expect(() => unzipEntries(bomb)).toThrow(CORRUPT));
    cheap(() => expect(() => readZip(bomb).get("xl/worksheets/sheet1.xml")!()).toThrow());
    expect(() => unzipEntries(zip([{ name: "a", content: "abc", declared: 4 }]))).toThrow(CORRUPT);
  });

  it("bounds the total over all entries", () => {
    const content = Buffer.alloc(1024);
    const two = zip([{ name: "a", content }, { name: "b", content }]);
    expect(() => unzipEntries(two, 2000)).toThrow(TOO_LARGE);
    expect(unzipEntries(two, 2048).size).toBe(2);
  });

  it("refuses offsets outside the file", () => {
    const bad = zip([{ name: "a", content: "abc" }]);
    bad.writeUInt32LE(0xfffffff0, bad.length - 22 + 16);
    expect(() => unzipEntries(bad)).toThrow(CORRUPT);
  });

  it("reads documents and XML with unclosed tags in one pass", () => {
    cheap(() => docxUnits(zip([{ name: "word/document.xml", content: "<w:p>".repeat(200_000) }])));
    cheap(() => readWorkbook(zip([{ name: "xl/workbook.xml", content: "<sheet ".repeat(200_000) }, { name: "xl/worksheets/sheet1.xml", content: "" }])));
    cheap(() => parseXml(`<a ${"x".repeat(200_000)}>`));
  });

  it("still reads what it writes", async () => {
    const buf = await writeXlsx([{ name: "A", columns: [{ title: "Code" }, { title: "Title" }], rows: [["x", 'a & "b"'], ["", "c"]] }]);
    const table = [["Code", "Title"], ["x", 'a & "b"'], ["", "c"]];
    expect(readXlsx(buf)).toEqual(table);
    expect(readWorkbook(buf)).toEqual([{ name: "A", rows: table }]);
  });
});
