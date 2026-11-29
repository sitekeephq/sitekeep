import { describe, expect, it } from "vitest";
import { decimalText, parseDecimal } from "../../src/shared/lib/decimal";

// #307: decimals typed with "," or "." and shown with the interface language's separator (Turkish in tests).
describe("decimal input", () => {
  it("reads a comma or a dot as the decimal separator", () => {
    expect(parseDecimal("2,5")).toBe(2.5);
    expect(parseDecimal("2.5")).toBe(2.5);
    expect(parseDecimal(" -0,25 ")).toBe(-0.25);
    expect(parseDecimal("1.234,5")).toBe(1234.5);
    expect(parseDecimal("1,234.5")).toBe(1234.5);
    expect(parseDecimal("1 234,5")).toBe(1234.5);
  });

  it("is null when empty or not a number", () => {
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal("  ")).toBeNull();
    expect(parseDecimal("abc")).toBeNull();
  });

  it("writes a stored number for an input without grouping", () => {
    expect(decimalText(1234.5)).toBe("1234,5");
    expect(decimalText(3)).toBe("3");
    expect(decimalText(null)).toBe("");
    expect(parseDecimal(decimalText(0.125))).toBe(0.125);
  });
});
