/** "Son 7 gün", "Bu ay", "Bu yıl" of the search panel (documents/search/DatePresets.tsx). */
import { describe, expect, it } from "vitest";
import { datePresetStarts } from "../../src/features/documents/search/DatePresets";

describe("date presets of the search panel", () => {
  it("start on local calendar days", () => {
    expect(datePresetStarts(new Date(2026, 11, 24, 23, 30))).toEqual({ week: "2026-12-18", month: "2026-12-01", year: "2026-01-01" });
  });

  it("cross month and year boundaries", () => {
    expect(datePresetStarts(new Date(2027, 0, 3, 0, 5))).toEqual({ week: "2026-12-28", month: "2027-01-01", year: "2027-01-01" });
  });
});
