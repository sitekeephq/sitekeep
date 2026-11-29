import { describe, expect, it } from "vitest";
import { measureMesh, polylineLength3d, principalAxes, type MeshPiece } from "../src/index.js";

/** A box sx × sy × sz from the origin, one vertex per face corner (web-ifc layout), outward winding. */
function box(sx: number, sy: number, sz: number) {
  const faces: [number[][], number[]][] = [
    [[[0, 0, 0], [0, sy, 0], [sx, sy, 0], [sx, 0, 0]], [0, 0, -1]],
    [[[0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz]], [0, 0, 1]],
    [[[0, 0, 0], [sx, 0, 0], [sx, 0, sz], [0, 0, sz]], [0, -1, 0]],
    [[[0, sy, 0], [0, sy, sz], [sx, sy, sz], [sx, sy, 0]], [0, 1, 0]],
    [[[0, 0, 0], [0, 0, sz], [0, sy, sz], [0, sy, 0]], [-1, 0, 0]],
    [[[sx, 0, 0], [sx, sy, 0], [sx, sy, sz], [sx, 0, sz]], [1, 0, 0]],
  ];
  const v: number[] = [];
  const ix: number[] = [];
  for (const [corners, n] of faces) {
    const base = v.length / 6;
    for (const c of corners) v.push(...c, ...n);
    ix.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { vertices: new Float32Array(v), index: new Uint32Array(ix) };
}

/** Column-major matrix: rotation by `deg` about z, uniform scale, translation. */
function matrix(deg = 0, scale = 1, t: [number, number, number] = [0, 0, 0]): number[] {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r) * scale, s = Math.sin(r) * scale;
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, scale, 0, t[0], t[1], t[2], 1];
}

const piece = (b: ReturnType<typeof box>, m = matrix()): MeshPiece => ({ ...b, matrix: m });

describe("measureMesh", () => {
  it("measures a closed box: volume, one-side area and its sides longest first", () => {
    const m = measureMesh([piece(box(6, 0.3, 0.1))]);
    expect(m.volume).toBeCloseTo(0.18, 4);
    expect(m.area).toBeCloseTo(1.8, 4); // the larger face
    expect(m.obb![0]).toBeCloseTo(6, 4);
    expect(m.obb![1]).toBeCloseTo(0.3, 4);
    expect(m.obb![2]).toBeCloseTo(0.1, 4);
  });

  it("follows the element's own axes, not the world axes (a diagonal tray keeps its length)", () => {
    const m = measureMesh([piece(box(6, 0.3, 0.1), matrix(37, 1, [500_000, 4_500_000, 30]))]);
    expect(m.obb![0]).toBeCloseTo(6, 3);
    expect(m.obb![1]).toBeCloseTo(0.3, 3);
    expect(m.volume).toBeCloseTo(0.18, 4);
  });

  it("applies the placement's scale (model in millimetres)", () => {
    const m = measureMesh([piece(box(6000, 300, 100), matrix(0, 0.001))]);
    expect(m.volume).toBeCloseTo(0.18, 4);
    expect(m.obb![0]).toBeCloseTo(6, 4);
  });

  it("gives no volume for an open surface", () => {
    const b = box(6, 0.3, 0.1);
    const open = { vertices: b.vertices, index: b.index.slice(6) }; // bottom face removed
    const m = measureMesh([piece(open)]);
    expect(m.volume).toBeNull();
    expect(m.obb![0]).toBeCloseTo(6, 4);
  });

  it("repairs faces web-ifc turned inside out before summing", () => {
    const b = box(6, 0.3, 0.1);
    const ix = b.index.slice();
    // Turn the top face (two triangles) around: the area vectors no longer sum to zero.
    for (const t of [6, 9]) [ix[t + 1], ix[t + 2]] = [ix[t + 2]!, ix[t + 1]!];
    const m = measureMesh([piece({ vertices: b.vertices, index: ix })]);
    expect(m.volume).toBeCloseTo(0.18, 4);
  });

  it("sums the pieces of an element", () => {
    const m = measureMesh([piece(box(1, 1, 1)), piece(box(1, 1, 1), matrix(0, 1, [3, 0, 0]))]);
    expect(m.volume).toBeCloseTo(2, 4);
    expect(m.obb![0]).toBeCloseTo(4, 3);
  });

  it("has nothing to measure without triangles", () => {
    expect(measureMesh([])).toEqual({ volume: null, area: null, obb: null });
  });
});

describe("principalAxes", () => {
  it("returns an orthonormal basis, largest eigenvalue first", () => {
    const axes = principalAxes([1, 0, 0, 5, 0, 3]);
    expect(Math.abs(axes[0]![1])).toBeCloseTo(1, 6);
    expect(Math.abs(axes[1]![2])).toBeCloseTo(1, 6);
    expect(Math.abs(axes[2]![0])).toBeCloseTo(1, 6);
  });
});

describe("polylineLength3d", () => {
  it("adds the segments", () => {
    expect(polylineLength3d([[0, 0, 0], [6, 0, 0], [6, 3, 0]])).toBeCloseTo(9, 9);
    expect(polylineLength3d([[0, 0], [3, 4]])).toBeCloseTo(5, 9);
  });
});
