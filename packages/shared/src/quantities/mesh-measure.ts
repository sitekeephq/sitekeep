/**
 * Quantities of one element measured from its triangle mesh (jobs/ifc-worker.ts writes them into the
 * element index, docs/features/QUANTITIES.md): volume, one-side area and the oriented bounding box.
 * Pure maths, shared so it is unit-tested here.
 */
import { consistentWinding } from "../viewers/mesh-winding.js";

/** One geometry of an element as web-ifc streams it. */
export interface MeshPiece {
  /** xyz + normal per vertex (web-ifc layout), in the geometry's own coordinates. */
  vertices: Float32Array;
  index: Uint32Array;
  /** Column-major 4×4 placement of the geometry (web-ifc flatTransformation, scaled to metres). */
  matrix: ArrayLike<number>;
}

export interface MeshMeasure {
  /** m³; null when a piece is not closed, or the sum is larger than the oriented box (impossible). */
  volume: number | null;
  /** m², the faces projected on the element's main direction (a wall's side, a slab's plan area). */
  area: number | null;
  /** Sides of the oriented bounding box in metres, longest first; null without triangles. */
  obb: [number, number, number] | null;
}

/** A measured volume may exceed the oriented box by this share (rounding of curved faces) and no more. */
const OBB_SLACK = 1.02;

/**
 * Volume, area and oriented bounding box of an element's pieces.
 * - Volume: signed tetrahedron sum (divergence theorem) per piece about the piece's own centroid,
 *   after making each closed piece consistently wound (web-ifc turns some extrusion walls inside out).
 *   A piece whose area vectors do not sum to zero is open: the element gets no volume. T-junctions from
 *   boolean cuts keep the sum at zero, so cut walls are still measured.
 * - Oriented box: the principal axes of the surface (area-weighted second moments of the triangles),
 *   the vertices projected on them. Never the axis-aligned box: a diagonal pipe keeps its own length.
 * Coordinates are taken relative to the first piece's placement, which keeps float precision on
 * georeferenced models.
 */
export function measureMesh(pieces: MeshPiece[]): MeshMeasure {
  const o = pieces.length ? [pieces[0]!.matrix[12]!, pieces[0]!.matrix[13]!, pieces[0]!.matrix[14]!] : [0, 0, 0];
  const points: Float64Array[] = [];
  const areaVectors: number[] = [];
  let volume = 0;
  let closed = true;
  // Area, first and second moments of the surface.
  let A = 0;
  const m1 = [0, 0, 0];
  const m2 = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const piece of pieces) {
    const index = piece.index.slice();
    const vertices = piece.vertices.slice();
    if (index.length && vertices.length) consistentWinding(vertices, index);
    const t = piece.matrix;
    const n = Math.floor(vertices.length / 6);
    const P = new Float64Array(n * 3);
    for (let v = 0; v < n; v++) {
      const x = vertices[v * 6]!, y = vertices[v * 6 + 1]!, z = vertices[v * 6 + 2]!;
      P[v * 3] = t[0]! * x + t[4]! * y + t[8]! * z + (t[12]! - o[0]!);
      P[v * 3 + 1] = t[1]! * x + t[5]! * y + t[9]! * z + (t[13]! - o[1]!);
      P[v * 3 + 2] = t[2]! * x + t[6]! * y + t[10]! * z + (t[14]! - o[2]!);
    }
    let cx = 0, cy = 0, cz = 0;
    for (let v = 0; v < n; v++) {
      cx += P[v * 3]!;
      cy += P[v * 3 + 1]!;
      cz += P[v * 3 + 2]!;
    }
    if (n) {
      cx /= n;
      cy /= n;
      cz /= n;
    }
    let vol = 0;
    let sx = 0, sy = 0, sz = 0, total = 0;
    for (let k = 0; k + 2 < index.length; k += 3) {
      const a = index[k]! * 3, b = index[k + 1]! * 3, c = index[k + 2]! * 3;
      const ax = P[a]!, ay = P[a + 1]!, az = P[a + 2]!;
      const bx = P[b]!, by = P[b + 1]!, bz = P[b + 2]!;
      const qx = P[c]!, qy = P[c + 1]!, qz = P[c + 2]!;
      // Tetrahedron with the piece's centroid.
      const ux = ax - cx, uy = ay - cy, uz = az - cz;
      const vx = bx - cx, vy = by - cy, vz = bz - cz;
      const wx = qx - cx, wy = qy - cy, wz = qz - cz;
      vol += (ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx)) / 6;
      const ex = bx - ax, ey = by - ay, ez = bz - az, fx = qx - ax, fy = qy - ay, fz = qz - az;
      const nx = (ey * fz - ez * fy) / 2, ny = (ez * fx - ex * fz) / 2, nz = (ex * fy - ey * fx) / 2;
      areaVectors.push(nx, ny, nz);
      sx += nx;
      sy += ny;
      sz += nz;
      const ta = Math.hypot(nx, ny, nz);
      total += ta;
      if (!ta) continue;
      // ∫ p pᵀ dA over a triangle = A/12 (a aᵀ + b bᵀ + c cᵀ + 9 m mᵀ), m its centroid.
      const mx = (ax + bx + qx) / 3, my = (ay + by + qy) / 3, mz = (az + bz + qz) / 3;
      A += ta;
      m1[0]! += ta * mx;
      m1[1]! += ta * my;
      m1[2]! += ta * mz;
      const f = ta / 12;
      m2[0]! += f * (ax * ax + bx * bx + qx * qx + 9 * mx * mx);
      m2[1]! += f * (ax * ay + bx * by + qx * qy + 9 * mx * my);
      m2[2]! += f * (ax * az + bx * bz + qx * qz + 9 * mx * mz);
      m2[3]! += f * (ay * ay + by * by + qy * qy + 9 * my * my);
      m2[4]! += f * (ay * az + by * bz + qy * qz + 9 * my * mz);
      m2[5]! += f * (az * az + bz * bz + qz * qz + 9 * mz * mz);
    }
    // A closed surface's area vectors sum to zero.
    if (Math.hypot(sx, sy, sz) > total * 1e-3) closed = false;
    volume += Math.abs(vol);
    points.push(P);
  }
  if (!(A > 0)) return { volume: null, area: null, obb: null };

  const mu = [m1[0]! / A, m1[1]! / A, m1[2]! / A];
  const cov = [
    m2[0]! / A - mu[0]! * mu[0]!,
    m2[1]! / A - mu[0]! * mu[1]!,
    m2[2]! / A - mu[0]! * mu[2]!,
    m2[3]! / A - mu[1]! * mu[1]!,
    m2[4]! / A - mu[1]! * mu[2]!,
    m2[5]! / A - mu[2]! * mu[2]!,
  ];
  const axes = principalAxes(cov);
  const sides = axes.map((d) => {
    let lo = Infinity, hi = -Infinity;
    for (const P of points)
      for (let k = 0; k + 2 < P.length; k += 3) {
        const s = P[k]! * d[0]! + P[k + 1]! * d[1]! + P[k + 2]! * d[2]!;
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      }
    return hi > lo ? hi - lo : 0;
  });
  sides.sort((a, b) => b - a);
  const obb: [number, number, number] = [round4(sides[0]!), round4(sides[1]!), round4(sides[2]!)];
  const box = sides[0]! * sides[1]! * sides[2]!;
  let v: number | null = closed && volume > 0 ? volume : null;
  if (v !== null && v > box * OBB_SLACK + 1e-9) v = null;
  const area = projectedArea(areaVectors);
  return { volume: v === null ? null : round6(v), area: area > 0 ? round6(area) : null, obb };
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * One-side area of a mesh along its main direction: d = dominant eigenvector of Σ |a| n nᵀ (area
 * vectors a = |a| n), area = Σ |a · d| / 2.
 */
export function projectedArea(areas: number[]): number {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let k = 0; k + 2 < areas.length; k += 3) {
    const x = areas[k]!, y = areas[k + 1]!, z = areas[k + 2]!;
    const len = Math.hypot(x, y, z);
    if (!len) continue;
    xx += (x * x) / len;
    xy += (x * y) / len;
    xz += (x * z) / len;
    yy += (y * y) / len;
    yz += (y * z) / len;
    zz += (z * z) / len;
  }
  const d = principalAxes([xx, xy, xz, yy, yz, zz])[0]!;
  let sum = 0;
  for (let k = 0; k + 2 < areas.length; k += 3) sum += Math.abs(areas[k]! * d[0]! + areas[k + 1]! * d[1]! + areas[k + 2]! * d[2]!);
  return sum / 2;
}

/**
 * Eigenvectors of a symmetric 3×3 matrix [xx, xy, xz, yy, yz, zz] (cyclic Jacobi), largest eigenvalue
 * first. Always an orthonormal basis, also for repeated eigenvalues.
 */
export function principalAxes(m: number[]): [number, number, number][] {
  const a = [
    [m[0]!, m[1]!, m[2]!],
    [m[1]!, m[3]!, m[4]!],
    [m[2]!, m[4]!, m[5]!],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!);
    const scale = Math.abs(a[0]![0]!) + Math.abs(a[1]![1]!) + Math.abs(a[2]![2]!);
    if (off <= 1e-15 * (scale || 1)) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const apq = a[p]![q]!;
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!, akq = a[k]![q]!;
        a[k]![p] = c * akp - s * akq;
        a[k]![q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!, aqk = a[q]![k]!;
        a[p]![k] = c * apk - s * aqk;
        a[q]![k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!, vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq;
        v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[j]![j]! - a[i]![i]!);
  return order.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!] as [number, number, number]);
}

/** Length of a polyline through 3D (or 2D) points. */
export function polylineLength3d(points: number[][]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    s += Math.hypot((b[0] ?? 0) - (a[0] ?? 0), (b[1] ?? 0) - (a[1] ?? 0), (b[2] ?? 0) - (a[2] ?? 0));
  }
  return s;
}
