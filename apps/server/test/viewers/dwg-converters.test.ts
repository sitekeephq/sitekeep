/**
 * DWG readers (#216 part B): LibreDWG dwg2dxf (default) and sitekeep-dwg on acadrust
 * (CDE_DWG_CONVERTER=acadrust | auto). Fake processes, plus the real programs when installed.
 * Fixture: test/fixtures/cad/rebar-sheet.dwg, written by acadrust's DWG writer from rebar-sheet.dxf
 * (make_fixtures.py; no customer data).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConverterUnavailableError, Converters, dwgConverterChoice, findAcadrust, findDwg2dxf, type ProcessRunner } from "../../src/previews/converters.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "7dcde-dwgconv-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const DWG = path.join(import.meta.dirname, "../fixtures/cad/rebar-sheet.dwg");
const EXPECTED = JSON.parse(readFileSync(path.join(import.meta.dirname, "../fixtures/cad/expected.json"), "utf8"))["rebar-sheet.dxf"] as { model: Record<string, number> };

/** A fake run of either program: writes a DXF where it was asked to and reports like the real one. */
const fake =
  (opts: { acadrust: "ok" | "fail"; calls: string[] }): ProcessRunner =>
  async (command, args) => {
    opts.calls.push(path.basename(command));
    const out = command.endsWith("sitekeep-dwg") ? args[2]! : args[args.indexOf("-o") + 1]!;
    if (command.endsWith("sitekeep-dwg")) {
      if (opts.acadrust === "fail") return { code: 1, stdout: '{"ok":false,"stage":"read","error":"unsupported object"}', stderr: "ERROR read" };
      writeFileSync(out, "0\nEOF\n");
      return { code: 0, stdout: '{"ok":true,"entities":{"LINE":1},"skippedRecords":2,"recoveredErrors":1}', stderr: "" };
    }
    writeFileSync(out, "0\nEOF\n");
    return { code: 0, stdout: "", stderr: "ERROR: Invalid DICTIONARY.itemhandles x 2\nERROR: Invalid MTEXT.text", errorLines: 2, entityErrorLines: 1 };
  };

describe("DWG reader choice", () => {
  const input = path.join(dir, "in.dwg");
  writeFileSync(input, "AC1032");

  it("reads CDE_DWG_CONVERTER (LibreDWG unless asked)", () => {
    expect(dwgConverterChoice({})).toBe("libredwg");
    expect(dwgConverterChoice({ CDE_DWG_CONVERTER: " Acadrust " })).toBe("acadrust");
    expect(dwgConverterChoice({ CDE_DWG_CONVERTER: "auto" })).toBe("auto");
    expect(dwgConverterChoice({ CDE_DWG_CONVERTER: "oda" })).toBe("libredwg");
  });

  it("uses LibreDWG by default even when sitekeep-dwg is installed", async () => {
    const calls: string[] = [];
    const c = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: "/x/sitekeep-dwg", runner: fake({ acadrust: "ok", calls }), dwgConverter: "libredwg" });
    expect(await c.dwgToDxf(input, path.join(dir, "a.dxf"))).toEqual({ errors: 2, entityErrors: 1, converter: "libredwg" });
    expect(calls).toEqual(["dwg2dxf"]);
    expect(c.status()).toMatchObject({ dwgConverter: "libredwg", acadrust: { available: true }, dwg2dxf: { available: true } });
  });

  it("uses sitekeep-dwg when asked; its skipped records count as entity errors", async () => {
    const calls: string[] = [];
    const c = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: "/x/sitekeep-dwg", runner: fake({ acadrust: "ok", calls }), dwgConverter: "acadrust" });
    expect(await c.dwgToDxf(input, path.join(dir, "b.dxf"))).toEqual({ errors: 3, entityErrors: 2, converter: "acadrust" });
    expect(calls).toEqual(["sitekeep-dwg"]);
  });

  it("auto falls back to LibreDWG when sitekeep-dwg fails; acadrust alone reports the failure", async () => {
    const calls: string[] = [];
    const warn: string[] = [];
    const auto = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: "/x/sitekeep-dwg", runner: fake({ acadrust: "fail", calls }), dwgConverter: "auto", warn: (m) => warn.push(m) });
    expect((await auto.dwgToDxf(input, path.join(dir, "c.dxf"))).converter).toBe("libredwg");
    expect(calls).toEqual(["sitekeep-dwg", "dwg2dxf"]);
    expect(warn[0]).toMatch(/unsupported object/);
    const only = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: "/x/sitekeep-dwg", runner: fake({ acadrust: "fail", calls: [] }), dwgConverter: "acadrust" });
    await expect(only.dwgToDxf(input, path.join(dir, "d.dxf"))).rejects.toThrow(/unsupported object/);
  });

  it("auto without sitekeep-dwg is LibreDWG; acadrust without it is 'unavailable'", async () => {
    const calls: string[] = [];
    const auto = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: null, runner: fake({ acadrust: "ok", calls }), dwgConverter: "auto" });
    expect((await auto.dwgToDxf(input, path.join(dir, "e.dxf"))).converter).toBe("libredwg");
    const none = new Converters({ dwg2dxfPath: "/x/dwg2dxf", acadrustPath: null, runner: fake({ acadrust: "ok", calls }), dwgConverter: "acadrust" });
    await expect(none.dwgToDxf(input, path.join(dir, "f.dxf"))).rejects.toBeInstanceOf(ConverterUnavailableError);
  });
});

/** Entities per type in the ENTITIES and BLOCKS sections of a DXF. */
function counts(file: string): Record<string, number> {
  const lines = readFileSync(file, "latin1").split(/\r?\n/);
  const out: Record<string, number> = {};
  let section = "";
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i]!.trim();
    const value = lines[i + 1]!.trim();
    if (code === "2" && lines[i - 1]?.trim() === "SECTION") section = value;
    else if (code === "0" && value === "ENDSEC") section = "";
    else if (code === "0" && (section === "ENTITIES" || section === "BLOCKS") && value !== "BLOCK" && value !== "ENDBLK") out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

const acadrust = findAcadrust();
const dwg2dxf = findDwg2dxf();
describe.runIf(!!acadrust)("sitekeep-dwg (installed)", () => {
  it("keeps every entity type of the rebar sheet", async () => {
    const out = path.join(dir, "real-ar.dxf");
    const r = await new Converters({ acadrustPath: acadrust!.path, dwgConverter: "acadrust" }).dwgToDxf(DWG, out);
    expect(r).toMatchObject({ converter: "acadrust", entityErrors: 0 });
    const n = counts(out);
    for (const t of ["HELIX", "MULTILEADER", "LEADER", "WIPEOUT", "IMAGE", "ARC_DIMENSION", "HATCH"]) expect(n[t] ?? 0).toBeGreaterThanOrEqual(EXPECTED.model[t]!);
    expect(execFileSync(acadrust!.path, ["--version"]).toString()).toMatch(/acadrust \d+\.\d+\.\d+/);
  });
});
describe.runIf(!!dwg2dxf)("LibreDWG dwg2dxf (installed)", () => {
  it("converts the rebar sheet", async () => {
    const out = path.join(dir, "real-lr.dxf");
    const r = await new Converters({ dwg2dxfPath: dwg2dxf!.path, dwgConverter: "libredwg" }).dwgToDxf(DWG, out);
    expect(r.converter).toBe("libredwg");
    expect(counts(out).MULTILEADER).toBe(EXPECTED.model.MULTILEADER);
  });
});
