import { describe, expect, it } from "vitest";
import { measureValue, metresPerUnitForRatio, metresPerUnitFromLine, pageScale, type MarkupShape } from "../src/index.js";

const base = { color: "#d92d20", width: 2 };

describe("PDF markup measurement (#207)", () => {
  it("a calibration line gives metres per PDF point", () => {
    expect(metresPerUnitFromLine([0, 0], [100, 0], 5)).toBeCloseTo(0.05);
    expect(metresPerUnitFromLine([0, 0], [0, 0], 5)).toBeNull();
    expect(metresPerUnitFromLine([0, 0], [10, 0], 0)).toBeNull();
  });

  it("a drawing scale 1:100 turns 72 points (one inch) into 2.54 m", () => {
    expect(72 * metresPerUnitForRatio(100)).toBeCloseTo(2.54);
  });

  it("measures distance, path length and area with and without a scale", () => {
    const line = { type: "measure", ...base, points: [[0, 0], [30, 40]] } as Extract<MarkupShape, { type: "measure" }>;
    expect(measureValue(line, 0.1)).toEqual({ value: expect.closeTo(5, 6), unit: "m" });
    const path = { ...line, points: [[0, 0], [30, 40], [30, 0]] } as typeof line;
    expect(measureValue(path, 0.1).value).toBeCloseTo(9);
    const area = { ...line, area: true, points: [[0, 0], [10, 0], [10, 20], [0, 20]] } as typeof line;
    expect(measureValue(area, 0.5)).toEqual({ value: expect.closeTo(50, 6), unit: "m2" });
    // No scale: paper millimetres (72 pt = 25.4 mm).
    expect(measureValue({ ...line, points: [[0, 0], [72, 0]] }, null)).toEqual({ value: expect.closeTo(25.4, 6), unit: "mm" });
  });

  it("the newest scale markup of a page wins", () => {
    const s1 = { type: "scale", ...base, metresPerUnit: 1, ratio: 10 } as MarkupShape;
    const s2 = { type: "scale", ...base, metresPerUnit: 2, from: [0, 0], to: [1, 1] } as MarkupShape;
    expect(pageScale([{ shapes: [s1] }, { shapes: [{ type: "pen", ...base, points: [[0, 0], [1, 1]] }] }, { shapes: [s2] }])?.metresPerUnit).toBe(2);
    expect(pageScale([])).toBeNull();
  });
});
