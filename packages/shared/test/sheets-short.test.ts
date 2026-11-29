import { describe, expect, it } from "vitest";
import { shortSheetNumber } from "../src/index.js";

describe("shortSheetNumber (#207 P2)", () => {
  it("takes the title block value first, else the tail of a long coded number", () => {
    expect(shortSheetNumber("PRJ-ABC-ZZ-01-DR-A-0101", " A1 ")).toBe("A1");
    expect(shortSheetNumber("PRJ-ABC-ZZ-01-DR-A-0101")).toBe("A-0101");
    expect(shortSheetNumber("PRJ_ABC_ZZ_01_DR_S_0201")).toBe("S-0201");
    expect(shortSheetNumber("A-101")).toBe("A-101");
    expect(shortSheetNumber("M-01-02")).toBe("M-01-02");
    expect(shortSheetNumber("Mimari Set-01")).toBe("Mimari Set-01");
  });
});
