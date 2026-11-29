/** Stored job / conversion errors from before they were made readable (#206: "[object WebAssembly.Exception]"). */
import { describe, expect, it } from "vitest";
import { readableJobError } from "../../src/jobs/readable-error.js";

describe("readableJobError", () => {
  it("replaces raw WebAssembly errors with the translated IFC reader text", () => {
    for (const raw of ["[object WebAssembly.Exception]", "RuntimeError: memory access out of bounds", "Aborted(OOM)"]) {
      const text = readableJobError(raw);
      expect(text, raw).not.toContain("[object");
      expect(text, raw).toMatch(/IFC/);
    }
  });

  it("leaves readable errors and empty values alone", () => {
    expect(readableJobError("Archive is corrupt")).toBe("Archive is corrupt");
    expect(readableJobError("")).toBe("");
    expect(readableJobError(null)).toBeNull();
  });
});
