import { describe, expect, it } from "vitest";
import { dateLayout, dateText, parseDateText } from "../../src/shared/lib/date-input";

// Bug 8 (demo videos): date fields follow the interface language, not the browser's or the OS's locale.
describe("date input text", () => {
  it("shows a date in the interface language's format", () => {
    expect(dateText("2026-01-05", "en-GB")).toBe("05/01/2026");
    expect(dateText("2026-01-05", "tr-TR")).toBe("05.01.2026");
    expect(dateText("", "en-GB")).toBe("");
    expect(dateText(null, "en-GB")).toBe("");
    expect(dateLayout("en-US")).toEqual({ order: ["month", "day", "year"], separator: "/" });
  });

  it("reads typed dates in the locale's order with any separator, and ISO dates", () => {
    expect(parseDateText("05/01/2026", "en-GB")).toBe("2026-01-05");
    expect(parseDateText("5.1.2026", "tr-TR")).toBe("2026-01-05");
    expect(parseDateText("05-01-26", "en-GB")).toBe("2026-01-05");
    expect(parseDateText("01/05/2026", "en-US")).toBe("2026-01-05");
    expect(parseDateText("2026-01-05", "en-GB")).toBe("2026-01-05");
    expect(parseDateText(" ", "en-GB")).toBe("");
  });

  it("is null for half-typed or impossible dates", () => {
    expect(parseDateText("05/01", "en-GB")).toBeNull();
    expect(parseDateText("31/02/2026", "en-GB")).toBeNull();
    expect(parseDateText("29/02/2028", "en-GB")).toBe("2028-02-29");
    expect(parseDateText("05/13/2026", "en-GB")).toBeNull();
    expect(parseDateText("05/01/202", "en-GB")).toBeNull();
  });
});
