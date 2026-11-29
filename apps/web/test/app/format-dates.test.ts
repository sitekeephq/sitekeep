import { describe, expect, it } from "vitest";
import { formatDate, formatDay } from "../../src/shared/lib/format";

describe("formatDate", () => {
  it("shows a date-only value as a date, never with a time shifted by the time zone", () => {
    expect(formatDate("2026-11-21")).toBe("21.11.2026");
    expect(formatDay("2026-11-19")).toBe("19.11.2026");
  });

  it("shows a moment with its time", () => {
    expect(formatDate("2026-11-21T12:30:00.000Z")).toMatch(/^21\.11\.2026 \d{2}:\d{2}$/);
  });
});
