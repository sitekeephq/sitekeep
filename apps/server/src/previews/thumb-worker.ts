/**
 * Worker thread: the small picture of a model or a drawing on file cards (share dialog, file drawer;
 * docs/features/VIEWERS.md#file-thumbnails). The server has no GPU, so both are drawn on the CPU:
 *
 * - model: the IFC (the file itself, or the IFC a module converted it to) is read once more with web-ifc,
 *   its meshes streamed (coarse curves) and drawn by a small z-buffer rasteriser in a south-east view from
 *   above, two-sided Lambert shading in the elements' own colours, outlines where depth or element changes,
 *   2× supersampled, transparent background. Never part of the conversion: its own job, after it.
 * - drawing: the prebuilt 2D scene (the "scene" preview, dxf-viewer's scene) is drawn with @napi-rs/canvas,
 *   model space when the drawing has a layout as well (the model-space-only scene), frozen and off layers
 *   hidden, colours corrected for a white sheet as the viewer does; framed on the robust extents.
 *
 * - page (external links only): the first page of a PDF (the file itself, or an office file's PDF) with pdf.js,
 *   whole, on a light grey card.
 * - image (external links only): the image scaled down to cover the card. Its size is read from the header
 *   first, so a huge image (or one that only claims to be small) is not decoded.
 *
 * Output: WebP. Kept free of relative imports so Node can run it directly (also as .ts in dev/tests).
 */
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setPriority } from "node:os";
import { gunzipSync } from "node:zlib";
import { parentPort, workerData } from "node:worker_threads";
import { createCanvas, Image, ImageData } from "@napi-rs/canvas";
import { robustBounds, type CadBox } from "@sitekeep/shared";

/** Picture size (a 240 × 180 card on a 2× screen). */
export const THUMB_WIDTH = 480;
export const THUMB_HEIGHT = 360;
/** Model meshes kept for the picture: past this many triangles the smallest elements are dropped. */
export const MODEL_MAX_TRIANGLES = 1_500_000;
/** Drawing primitives (segments + triangles) drawn at most; the rest is left out. */
export const DRAWING_MAX_PRIMITIVES = 3_000_000;
const SS = 2;
const WEBP_QUALITY = 82;

export interface ThumbResult {
  width: number;
  height: number;
  /** Encoded image. */
  image: Uint8Array;
  /** Triangles (model) or primitives (drawing) drawn. */
  drawn: number;
  /** Model: elements dropped to stay in the triangle budget; drawing: primitives over the budget. */
  skipped: number;
  /** Drawing: the model-space-only scene was used. */
  modelSpace?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Model

/** One element's triangles in world coordinates (Y up, as web-ifc places them), and its colour. */
export interface ThumbMesh {
  /** x, y, z of three corners per triangle. */
  tris: Float32Array;
  color: [number, number, number, number];
  box: [number, number, number, number, number, number];
}

function boxOf(tris: Float32Array): ThumbMesh["box"] {
  const b: ThumbMesh["box"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i]!;
    const y = tris[i + 1]!;
    const z = tris[i + 2]!;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (z < b[2]) b[2] = z;
    if (x > b[3]) b[3] = x;
    if (y > b[4]) b[4] = y;
    if (z > b[5]) b[5] = z;
  }
  return b;
}

/**
 * The frame of a picture: robustBounds (the main body without stray far-away things), unless the full
 * extent is at most four times as wide and high: then nothing is far away, and everything is kept.
 */
export function pictureFrame(xy: ArrayLike<number>): CadBox | null {
  const core = robustBounds(xy);
  if (!core) return null;
  const full: CadBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i + 1 < xy.length; i += 2) {
    const x = xy[i]!;
    const y = xy[i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < full.minX) full.minX = x;
    if (x > full.maxX) full.maxX = x;
    if (y < full.minY) full.minY = y;
    if (y > full.maxY) full.maxY = y;
  }
  const near = (a: number, b: number) => a <= 4 * Math.max(b, 1e-12);
  return near(full.maxX - full.minX, core.maxX - core.minX) && near(full.maxY - full.minY, core.maxY - core.minY) ? full : core;
}

const diag = (b: ThumbMesh["box"]) => Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);

/**
 * Collects meshes within the triangle budget: past it, the smallest elements (by their box) are dropped
 * until 70% of the budget is left; a thumbnail loses nothing it could show.
 */
export class MeshBudget {
  readonly meshes: ThumbMesh[] = [];
  private triangles = 0;
  skipped = 0;
  private readonly max: number;
  // No parameter property: the worker runs as plain TypeScript (type stripping only).
  constructor(max = MODEL_MAX_TRIANGLES) {
    this.max = max;
  }
  add(tris: Float32Array, color: ThumbMesh["color"]): void {
    if (tris.length < 9 || color[3] < 0.1) return;
    const box = boxOf(tris);
    if (!box.every(Number.isFinite)) return;
    this.meshes.push({ tris, color, box });
    this.triangles += tris.length / 9;
    if (this.triangles > this.max) this.prune();
  }
  private prune(): void {
    this.meshes.sort((a, b) => diag(b.box) - diag(a.box));
    while (this.triangles > this.max * 0.7 && this.meshes.length > 1) {
      const m = this.meshes.pop()!;
      this.triangles -= m.tris.length / 9;
      this.skipped++;
    }
  }
}

type V3 = [number, number, number];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: ArrayLike<number>, o = 0) => a[0] * b[o]! + a[1] * b[o + 1]! + a[2] * b[o + 2]!;

/** From the south-east, above (web-ifc: x east, y up, z south). */
const VIEW: V3 = norm([1, 0.8, 1]);
const RIGHT: V3 = norm(cross([0, 1, 0], VIEW));
const UP: V3 = norm(cross(VIEW, RIGHT));
const LIGHT: V3 = norm([VIEW[0] - 0.35 * RIGHT[0] + 0.6 * UP[0], VIEW[1] - 0.35 * RIGHT[1] + 0.6 * UP[1], VIEW[2] - 0.35 * RIGHT[2] + 0.6 * UP[2]]);

/**
 * Draws the meshes into RGBA (transparent background). Framing: the projected centres of the elements
 * through robustBounds (a stray element far away does not shrink the building to a dot), then every element
 * whose centre lies inside, whole.
 */
export function rasterizeModel(meshes: ThumbMesh[], width = THUMB_WIDTH, height = THUMB_HEIGHT): { rgba: Uint8ClampedArray; drawn: number } | null {
  if (!meshes.length) return null;
  const centres = new Float64Array(meshes.length * 2);
  meshes.forEach((m, i) => {
    const c = [(m.box[0] + m.box[3]) / 2, (m.box[1] + m.box[4]) / 2, (m.box[2] + m.box[5]) / 2];
    centres[2 * i] = dot(RIGHT, c);
    centres[2 * i + 1] = dot(UP, c);
  });
  const core = pictureFrame(centres);
  const frame: CadBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const inFrame: boolean[] = meshes.map((m, i) => {
    const sx = centres[2 * i]!;
    const sy = centres[2 * i + 1]!;
    if (core && (sx < core.minX || sx > core.maxX || sy < core.minY || sy > core.maxY)) return false;
    for (let k = 0; k < 8; k++) {
      const p = [m.box[k & 1 ? 3 : 0], m.box[k & 2 ? 4 : 1], m.box[k & 4 ? 5 : 2]];
      const x = dot(RIGHT, p);
      const y = dot(UP, p);
      if (x < frame.minX) frame.minX = x;
      if (x > frame.maxX) frame.maxX = x;
      if (y < frame.minY) frame.minY = y;
      if (y > frame.maxY) frame.maxY = y;
    }
    return true;
  });
  if (!Number.isFinite(frame.minX)) return null;
  const W = width * SS;
  const H = height * SS;
  const margin = 0.06;
  const spanX = Math.max(frame.maxX - frame.minX, 1e-6);
  const spanY = Math.max(frame.maxY - frame.minY, 1e-6);
  const scale = Math.min((W * (1 - 2 * margin)) / spanX, (H * (1 - 2 * margin)) / spanY);
  const ox = W / 2 - ((frame.minX + frame.maxX) / 2) * scale;
  const oy = H / 2 + ((frame.minY + frame.maxY) / 2) * scale;

  const depth = new Float64Array(W * H).fill(-Infinity);
  const bias = 0.5 / scale;
  const ids = new Int32Array(W * H).fill(-1);
  const rgb = new Float32Array(W * H * 3);
  let drawn = 0;
  const sx = new Float64Array(3);
  const sy = new Float64Array(3);
  const sz = new Float64Array(3);

  const drawPass = (transparent: boolean) => {
    meshes.forEach((m, id) => {
      if (!inFrame[id] || m.color[3] < 0.95 !== transparent) return;
      const [cr, cg, cb, ca] = m.color;
      const t = m.tris;
      for (let i = 0; i + 8 < t.length; i += 9) {
        for (let k = 0; k < 3; k++) {
          const o = i + 3 * k;
          sx[k] = dot(RIGHT, t, o) * scale + ox;
          sy[k] = oy - dot(UP, t, o) * scale;
          sz[k] = dot(VIEW, t, o);
        }
        const area = (sx[1]! - sx[0]!) * (sy[2]! - sy[0]!) - (sx[2]! - sx[0]!) * (sy[1]! - sy[0]!);
        if (!(Math.abs(area) > 1e-9)) continue;
        // Two-sided Lambert from the world normal, a little extra on faces looking up.
        const n = norm(cross([t[i + 3]! - t[i]!, t[i + 4]! - t[i + 1]!, t[i + 5]! - t[i + 2]!], [t[i + 6]! - t[i]!, t[i + 7]! - t[i + 1]!, t[i + 8]! - t[i + 2]!]));
        const shade = Math.min(1, 0.42 + 0.48 * Math.abs(dot(LIGHT, n)) + 0.1 * Math.abs(n[1]));
        const r = cr * shade;
        const g = cg * shade;
        const b = cb * shade;
        const x0 = Math.max(0, Math.floor(Math.min(sx[0]!, sx[1]!, sx[2]!)));
        const x1 = Math.min(W - 1, Math.ceil(Math.max(sx[0]!, sx[1]!, sx[2]!)));
        const y0 = Math.max(0, Math.floor(Math.min(sy[0]!, sy[1]!, sy[2]!)));
        const y1 = Math.min(H - 1, Math.ceil(Math.max(sy[0]!, sy[1]!, sy[2]!)));
        if (x0 > x1 || y0 > y1) continue;
        drawn++;
        const inv = 1 / area;
        for (let y = y0; y <= y1; y++) {
          const py = y + 0.5;
          for (let x = x0; x <= x1; x++) {
            const px = x + 0.5;
            const w0 = ((sx[1]! - px) * (sy[2]! - py) - (sx[2]! - px) * (sy[1]! - py)) * inv;
            const w1 = ((sx[2]! - px) * (sy[0]! - py) - (sx[0]! - px) * (sy[2]! - py)) * inv;
            const w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const z = w0 * sz[0]! + w1 * sz[1]! + w2 * sz[2]!;
            const p = y * W + x;
            // Within half a pixel of what is there: the first one drawn stays (coplanar faces of two elements
            // would otherwise flicker between them, pixel by pixel).
            if (z <= depth[p]! + bias) continue;
            if (transparent) {
              rgb[p * 3] = rgb[p * 3]! * (1 - ca) + r * ca;
              rgb[p * 3 + 1] = rgb[p * 3 + 1]! * (1 - ca) + g * ca;
              rgb[p * 3 + 2] = rgb[p * 3 + 2]! * (1 - ca) + b * ca;
              if (ids[p] === -1) {
                // Glass in front of nothing: seen against the card, kept faint.
                ids[p] = -2;
                rgb[p * 3] = r;
                rgb[p * 3 + 1] = g;
                rgb[p * 3 + 2] = b;
              }
            } else {
              depth[p] = z;
              ids[p] = id;
              rgb[p * 3] = r;
              rgb[p * 3 + 1] = g;
              rgb[p * 3 + 2] = b;
            }
          }
        }
      }
    });
  };
  drawPass(false);
  drawPass(true);
  if (!drawn) return null;

  // Outlines: the silhouette, creases and steps (the depth's second difference: zero across a flat face,
  // however steep), and between elements that are not in one plane (coplanar ones would flicker).
  const px1 = 1 / scale;
  const edge = new Float32Array(W * H).fill(1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (ids[p]! < 0) continue;
      let e = 1;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || ids[p - 1]! < 0 || ids[p + 1]! < 0 || ids[p - W]! < 0 || ids[p + W]! < 0) e = 0.55;
      else {
        const d = depth[p]!;
        const lx = Math.abs(depth[p - 1]! + depth[p + 1]! - 2 * d);
        const ly = Math.abs(depth[p - W]! + depth[p + W]! - 2 * d);
        if (lx > 2 * px1 || ly > 2 * px1) e = 0.6;
        else if ((ids[p + 1] !== ids[p] && Math.abs(depth[p + 1]! - d) > px1) || (ids[p + W] !== ids[p] && Math.abs(depth[p + W]! - d) > px1)) e = 0.8;
      }
      edge[p] = e;
    }
  }

  // 2 × 2 → 1, alpha = coverage (glass alone counts half).
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let cover = 0;
      for (let dy = 0; dy < SS; dy++)
        for (let dx = 0; dx < SS; dx++) {
          const p = (y * SS + dy) * W + x * SS + dx;
          if (ids[p] === -1) continue;
          const wgt = ids[p] === -2 ? 0.5 : 1;
          const e = edge[p]!;
          r += rgb[p * 3]! * e * wgt;
          g += rgb[p * 3 + 1]! * e * wgt;
          b += rgb[p * 3 + 2]! * e * wgt;
          cover += wgt;
        }
      const o = (y * width + x) * 4;
      if (!cover) continue;
      out[o] = (r / cover) * 255;
      out[o + 1] = (g / cover) * 255;
      out[o + 2] = (b / cover) * 255;
      out[o + 3] = (cover / (SS * SS)) * 255;
    }
  }
  return { rgba: out, drawn };
}

function encode(rgba: Uint8ClampedArray, width: number, height: number, background?: string): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  // A copy of its own: the bytes are transferred to the parent thread.
  return new Uint8Array(canvas.encodeSync("webp", WEBP_QUALITY));
}

export interface ModelThumbInput {
  task: "model";
  ifcPath: string;
  wasmDir: string;
  /** Linux nice value of the thread. */
  nice?: number;
}

function fileReader(fd: number) {
  const chunk = 4 * 1024 * 1024;
  const buffer = new Uint8Array(chunk);
  return (offset: number, size = chunk) => {
    const buf = size <= chunk ? buffer : new Uint8Array(size);
    const n = readSync(fd, buf, 0, Math.min(size, buf.length), offset);
    return buf.subarray(0, n);
  };
}

/** Reads the IFC's meshes with web-ifc and draws them. */
export async function modelThumbnail(input: Omit<ModelThumbInput, "task">): Promise<ThumbResult> {
  const WebIFC = await import("web-ifc");
  const api = new WebIFC.IfcAPI();
  api.SetWasmPath(input.wasmDir, true);
  await api.Init();
  const budget = new MeshBudget();
  const fd = openSync(input.ifcPath, "r");
  try {
    const read = fileReader(fd);
    // Coarse curves (a picture this small shows no facets) and coordinates near the origin (float32).
    const modelId = api.OpenModelFromCallback((offset: number, size: number) => read(offset, size), { COORDINATE_TO_ORIGIN: true, CIRCLE_SEGMENTS: 6 });
    try {
      api.StreamAllMeshes(modelId, (mesh) => {
        const n = mesh.geometries.size();
        for (let g = 0; g < n; g++) {
          const pg = mesh.geometries.get(g);
          const geometry = api.GetGeometry(modelId, pg.geometryExpressID);
          try {
            const v = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize());
            const idx = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize());
            const m = pg.flatTransformation;
            const tris = new Float32Array(Math.floor(idx.length / 3) * 9);
            for (let i = 0; i + 2 < idx.length; i += 3) {
              for (let k = 0; k < 3; k++) {
                const at = idx[i + k]! * 6;
                const x = v[at]!;
                const y = v[at + 1]!;
                const z = v[at + 2]!;
                const o = (i + k) * 3;
                tris[o] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
                tris[o + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
                tris[o + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
              }
            }
            budget.add(tris, [pg.color.x, pg.color.y, pg.color.z, pg.color.w]);
          } finally {
            geometry.delete();
          }
        }
      });
    } finally {
      api.CloseModel(modelId);
    }
  } finally {
    closeSync(fd);
  }
  const r = rasterizeModel(budget.meshes);
  if (!r) throw new Error("The model has no geometry to draw.");
  return { width: THUMB_WIDTH, height: THUMB_HEIGHT, image: encode(r.rgba, THUMB_WIDTH, THUMB_HEIGHT), drawn: r.drawn, skipped: budget.skipped };
}

// ---------------------------------------------------------------------------------------------
// Drawing

const MAGIC = "7DSCENE1";
const SCENE_WIDTH = { vertices: 4, indices: 2, transforms: 4 } as const;
/** dxf-viewer BatchingKey.GeometryType and ColorCode. */
const GT = { POINTS: 0, LINES: 1, INDEXED_LINES: 2, TRIANGLES: 3, INDEXED_TRIANGLES: 4, BLOCK_INSTANCE: 5, POINT_INSTANCE: 6 } as const;
const BY_LAYER = -1;
const BY_BLOCK = -2;

interface SceneBatch {
  key: { layerName: string | null; blockName: string | null; geometryType: number; color: number };
  verticesOffset?: number;
  verticesSize?: number;
  transformsOffset?: number;
  transformsSize?: number;
  chunks?: { verticesOffset: number; verticesSize: number; indicesOffset: number; indicesSize: number }[];
}

export interface ThumbScene {
  batches: SceneBatch[];
  layers: { name: string; color: number; frozen?: boolean; off?: boolean }[];
  vertices: Float32Array;
  indices: Uint16Array;
  transforms: Float32Array;
}

/** Reads a scene container (scene-worker.ts encodeScene; gzip already undone). */
export function readScene(buf: Uint8Array): ThumbScene {
  if (Buffer.from(buf.buffer, buf.byteOffset, 8).toString("latin1") !== MAGIC) throw new Error("Not a 2D scene file.");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = view.getUint32(8, true);
  const json = JSON.parse(Buffer.from(buf.buffer, buf.byteOffset + 12, len).toString("utf8")) as {
    scene: { batches: SceneBatch[]; layers: ThumbScene["layers"] };
    buffers: Record<keyof typeof SCENE_WIDTH, [number, number]>;
    shuffled?: boolean;
  };
  const part = (k: keyof typeof SCENE_WIDTH): ArrayBuffer => {
    const [o, l] = json.buffers[k];
    const src = buf.subarray(o, o + l);
    if (!json.shuffled) return src.slice().buffer;
    const w = SCENE_WIDTH[k];
    const out = new Uint8Array(src.length);
    const n = Math.floor(src.length / w);
    for (let b = 0; b < w; b++) for (let i = 0, j = b; i < n; i++, j += w) out[j] = src[b * n + i]!;
    for (let q = n * w; q < src.length; q++) out[q] = src[q]!;
    return out.buffer;
  };
  return {
    batches: json.scene.batches,
    layers: json.scene.layers ?? [],
    vertices: new Float32Array(part("vertices")),
    indices: new Uint16Array(part("indices")),
    transforms: new Float32Array(part("transforms")),
  };
}

/** One drawable piece: vertices (2D) and its primitive kind, in block or world coordinates. */
interface Piece {
  lines: boolean;
  /** Vertex pairs (lines) or triples (triangles), already expanded from indices. */
  xy: Float32Array;
}

function piecesOf(scene: ThumbScene, b: SceneBatch): Piece[] {
  const t = b.key.geometryType;
  if (t === GT.LINES || t === GT.TRIANGLES) {
    const xy = scene.vertices.subarray(b.verticesOffset!, b.verticesOffset! + b.verticesSize!);
    return [{ lines: t === GT.LINES, xy }];
  }
  if (t === GT.INDEXED_LINES || t === GT.INDEXED_TRIANGLES) {
    return (b.chunks ?? []).map((c) => {
      const v = scene.vertices.subarray(c.verticesOffset, c.verticesOffset + c.verticesSize);
      const idx = scene.indices.subarray(c.indicesOffset, c.indicesOffset + c.indicesSize);
      const xy = new Float32Array(idx.length * 2);
      for (let i = 0; i < idx.length; i++) {
        xy[2 * i] = v[idx[i]! * 2]!;
        xy[2 * i + 1] = v[idx[i]! * 2 + 1]!;
      }
      return { lines: t === GT.INDEXED_LINES, xy };
    });
  }
  return [];
}

/** dxf-viewer's contrast correction (ColorTransform.js) for a white sheet. */
type ColorFix = (color: number) => number;

/**
 * Draws a scene on a white sheet: top-level batches, then block instances (each definition batch moved by
 * every instance's 2 × 3 transform, row-major as dxf-viewer stores it). Hidden layers are left out.
 */
export function drawScene(scene: ThumbScene, fix: ColorFix, width = THUMB_WIDTH, height = THUMB_HEIGHT): { rgba: Uint8ClampedArray; drawn: number; skipped: number } | null {
  const layers = new Map(scene.layers.map((l) => [l.name, l]));
  const hidden = (name: string | null | undefined) => {
    const l = name ? layers.get(name) : undefined;
    return !!l && (!!l.frozen || !!l.off);
  };
  const layerColor = (name: string | null | undefined) => (name ? (layers.get(name)?.color ?? 0) : 0);
  const blocks = new Map<string, SceneBatch[]>();
  const top: SceneBatch[] = [];
  const instances: SceneBatch[] = [];
  for (const b of scene.batches) {
    const t = b.key.geometryType;
    if (t === GT.POINTS || t === GT.POINT_INSTANCE) continue;
    if (t === GT.BLOCK_INSTANCE) instances.push(b);
    else if (b.key.blockName) {
      const list = blocks.get(b.key.blockName) ?? [];
      list.push(b);
      blocks.set(b.key.blockName, list);
    } else top.push(b);
  }
  const blockBox = new Map<string, CadBox | null>();
  const boxOfBlock = (name: string): CadBox | null => {
    if (blockBox.has(name)) return blockBox.get(name)!;
    const bx: CadBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const b of blocks.get(name) ?? [])
      for (const p of piecesOf(scene, b))
        for (let i = 0; i + 1 < p.xy.length; i += 2) {
          bx.minX = Math.min(bx.minX, p.xy[i]!);
          bx.maxX = Math.max(bx.maxX, p.xy[i]!);
          bx.minY = Math.min(bx.minY, p.xy[i + 1]!);
          bx.maxY = Math.max(bx.maxY, p.xy[i + 1]!);
        }
    const r = Number.isFinite(bx.minX) ? bx : null;
    blockBox.set(name, r);
    return r;
  };

  // Extents: a sample of the vertices drawn and the corners of every visible instance.
  const sample: number[] = [];
  const topPieces = top.filter((b) => !hidden(b.key.layerName)).map((b) => ({ b, pieces: piecesOf(scene, b) }));
  let total = 0;
  for (const { pieces } of topPieces) for (const p of pieces) total += p.xy.length / 2;
  const step = Math.max(1, Math.ceil(total / 150_000));
  for (const { pieces } of topPieces) for (const p of pieces) for (let i = 0; i + 1 < p.xy.length; i += 2 * step) sample.push(p.xy[i]!, p.xy[i + 1]!);
  const tf = scene.transforms;
  for (const b of instances) {
    if (hidden(b.key.layerName) || !b.key.blockName) continue;
    const bx = boxOfBlock(b.key.blockName);
    if (!bx) continue;
    const n = (b.transformsSize ?? 0) / 6;
    const istep = Math.max(1, Math.ceil(n / 20_000));
    for (let k = 0; k < n; k += istep) {
      const o = b.transformsOffset! + k * 6;
      for (const [x, y] of [
        [bx.minX, bx.minY],
        [bx.maxX, bx.maxY],
        [bx.minX, bx.maxY],
        [bx.maxX, bx.minY],
      ] as const)
        sample.push(tf[o]! * x + tf[o + 1]! * y + tf[o + 2]!, tf[o + 3]! * x + tf[o + 4]! * y + tf[o + 5]!);
    }
  }
  const frame = pictureFrame(sample);
  if (!frame) return null;
  const margin = 0.04;
  const spanX = Math.max(frame.maxX - frame.minX, 1e-9);
  const spanY = Math.max(frame.maxY - frame.minY, 1e-9);
  const scale = Math.min((width * (1 - 2 * margin)) / spanX, (height * (1 - 2 * margin)) / spanY);
  const ox = width / 2 - ((frame.minX + frame.maxX) / 2) * scale;
  const oy = height / 2 + ((frame.minY + frame.maxY) / 2) * scale;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.lineWidth = 0.8;
  ctx.lineCap = "round";
  let drawn = 0;
  let skipped = 0;
  const css = (color: number) => `#${(fix(color < 0 ? 0 : color) & 0xffffff).toString(16).padStart(6, "0")}`;
  /** Draws pieces with an optional instance transform; false once the budget is spent. */
  const draw = (pieces: Piece[], color: number, m?: ArrayLike<number>, at = 0): boolean => {
    for (const p of pieces) {
      const per = p.lines ? 4 : 6;
      const count = Math.floor(p.xy.length / per);
      if (drawn + count > DRAWING_MAX_PRIMITIVES) {
        skipped += count;
        return false;
      }
      drawn += count;
      ctx.beginPath();
      const xy = p.xy;
      for (let i = 0; i + per - 1 < xy.length; i += per) {
        for (let k = 0; k < per; k += 2) {
          let x = xy[i + k]!;
          let y = xy[i + k + 1]!;
          if (m) {
            const tx = m[at]! * x + m[at + 1]! * y + m[at + 2]!;
            y = m[at + 3]! * x + m[at + 4]! * y + m[at + 5]!;
            x = tx;
          }
          const px = x * scale + ox;
          const py = oy - y * scale;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        if (!p.lines) ctx.closePath();
      }
      if (p.lines) {
        ctx.strokeStyle = css(color);
        ctx.stroke();
      } else {
        ctx.fillStyle = css(color);
        ctx.fill();
      }
    }
    return true;
  };
  let room = true;
  for (const { b, pieces } of topPieces) {
    if (!room) break;
    room = draw(pieces, b.key.color === BY_LAYER ? layerColor(b.key.layerName) : b.key.color);
  }
  for (const inst of instances) {
    if (!room) break;
    if (hidden(inst.key.layerName) || !inst.key.blockName) continue;
    const defs = blocks.get(inst.key.blockName) ?? [];
    const n = (inst.transformsSize ?? 0) / 6;
    for (const def of defs) {
      if (!room) break;
      // INSERT layer first (as the viewer), else the definition's.
      if (hidden(inst.key.layerName ?? def.key.layerName)) continue;
      const dc = def.key.color;
      const color =
        dc === BY_BLOCK
          ? inst.key.color === BY_LAYER
            ? layerColor(inst.key.layerName)
            : inst.key.color
          : dc === BY_LAYER
            ? layerColor(def.key.layerName ?? inst.key.layerName)
            : dc;
      const pieces = piecesOf(scene, def);
      for (let k = 0; k < n && room; k++) room = draw(pieces, color, tf, inst.transformsOffset! + k * 6);
    }
  }
  if (!drawn) return null;
  const img = ctx.getImageData(0, 0, width, height);
  return { rgba: img.data, drawn, skipped };
}

export interface DrawingThumbInput {
  task: "drawing";
  /** gzip scene files to try in order (model space first). */
  scenes: { path: string; modelSpace: boolean }[];
}

/** Draws the first of the scenes that has something to show. */
export async function drawingThumbnail(input: Omit<DrawingThumbInput, "task">): Promise<ThumbResult> {
  const { TransformColor } = (await import("dxf-viewer/src/ColorTransform.js")) as {
    TransformColor(color: number, clear: number, correction: boolean, inversion: boolean): number;
  };
  const fix: ColorFix = (c) => TransformColor(c, 0xffffff, true, false);
  for (const s of input.scenes) {
    const scene = readScene(gunzipSync(readFileSync(s.path)));
    const r = drawScene(scene, fix);
    if (!r) continue;
    return { width: THUMB_WIDTH, height: THUMB_HEIGHT, image: encode(r.rgba, THUMB_WIDTH, THUMB_HEIGHT, "#ffffff"), drawn: r.drawn, skipped: r.skipped, modelSpace: s.modelSpace };
  }
  throw new Error("The drawing has nothing to draw.");
}

// ---------------------------------------------------------------------------------------------
// First page of a PDF, image (external links)

/** Card behind a page (the page itself is white). */
const CARD_BACKGROUND = "#eef1f5";
/** Images larger than this many pixels are not decoded (a 50 MP photo is about 200 MB of memory). */
export const IMAGE_MAX_PIXELS = 50_000_000;
/** Larger images embedded in a PDF page are left out (pdf.js maxImageSize). */
const PAGE_MAX_IMAGE_PIXELS = 30_000_000;

export interface PageThumbInput {
  task: "page";
  pdfPath: string;
}

export interface ImageThumbInput {
  task: "image";
  imagePath: string;
}

/** The first page, whole, centred on the card. */
export async function pageThumbnail(input: Omit<PageThumbInput, "task">): Promise<ThumbResult> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const dir = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({
    data: new Uint8Array(readFileSync(input.pdfPath)),
    standardFontDataUrl: `${dir}/standard_fonts/`,
    cMapUrl: `${dir}/cmaps/`,
    cMapPacked: true,
    maxImageSize: PAGE_MAX_IMAGE_PIXELS,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const pad = 16;
    const scale = Math.min((THUMB_WIDTH - 2 * pad) / base.width, (THUMB_HEIGHT - 2 * pad) / base.height);
    const w = Math.max(1, Math.round(base.width * scale));
    const h = Math.max(1, Math.round(base.height * scale));
    const pageCanvas = createCanvas(w, h);
    const pctx = pageCanvas.getContext("2d");
    pctx.fillStyle = "#ffffff";
    pctx.fillRect(0, 0, w, h);
    await page.render({ canvas: pageCanvas as never, canvasContext: pctx as never, viewport: page.getViewport({ scale }), background: "#ffffff" }).promise;
    page.cleanup();
    const canvas = createCanvas(THUMB_WIDTH, THUMB_HEIGHT);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = CARD_BACKGROUND;
    ctx.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    ctx.drawImage(pageCanvas, Math.round((THUMB_WIDTH - w) / 2), Math.round((THUMB_HEIGHT - h) / 2));
    return { width: THUMB_WIDTH, height: THUMB_HEIGHT, image: new Uint8Array(canvas.encodeSync("webp", WEBP_QUALITY)), drawn: 1, skipped: 0 };
  } finally {
    await task.destroy();
  }
}

/** Width and height from an image's header (PNG, JPEG, GIF, WebP, BMP); null when they cannot be read. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ascii = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  if (b.length >= 24 && b[0] === 0x89 && ascii(1, 3) === "PNG") return { width: dv.getUint32(16), height: dv.getUint32(20) };
  if (b.length >= 10 && ascii(0, 3) === "GIF") return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
  if (b.length >= 26 && ascii(0, 2) === "BM") return { width: Math.abs(dv.getInt32(18, true)), height: Math.abs(dv.getInt32(22, true)) };
  if (b.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8X") return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
    if (chunk === "VP8 ") return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = dv.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null;
      const marker = b[o + 1]!;
      if (marker === 0xff) {
        o++;
        continue;
      }
      const len = dv.getUint16(o + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: dv.getUint16(o + 7), height: dv.getUint16(o + 5) };
      if (len < 2) return null;
      o += 2 + len;
    }
  }
  return null;
}

/** The image scaled to cover the card. */
export async function imageThumbnail(input: Omit<ImageThumbInput, "task">): Promise<ThumbResult> {
  const bytes = readFileSync(input.imagePath);
  const size = imageSize(bytes);
  if (!size || !size.width || !size.height) throw new Error("The image size could not be read.");
  if (size.width * size.height > IMAGE_MAX_PIXELS) throw new Error(`The image is larger than ${IMAGE_MAX_PIXELS / 1_000_000} MP.`);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = (err) => reject(err instanceof Error ? err : new Error(String(err)));
    img.src = bytes;
  });
  const scale = Math.max(THUMB_WIDTH / img.width, THUMB_HEIGHT / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  const canvas = createCanvas(THUMB_WIDTH, THUMB_HEIGHT);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = CARD_BACKGROUND;
  ctx.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, (THUMB_WIDTH - w) / 2, (THUMB_HEIGHT - h) / 2, w, h);
  return { width: THUMB_WIDTH, height: THUMB_HEIGHT, image: new Uint8Array(canvas.encodeSync("webp", WEBP_QUALITY)), drawn: 1, skipped: 0 };
}

const TASKS = new Set(["model", "drawing", "page", "image"]);
if (parentPort && workerData && TASKS.has((workerData as { task?: string }).task ?? "")) {
  const port = parentPort;
  const data = workerData as ModelThumbInput | DrawingThumbInput | PageThumbInput | ImageThumbInput;
  if (data.task === "model" && data.nice && process.platform === "linux") {
    try {
      setPriority(0, data.nice);
    } catch {
      /* not allowed: normal priority */
    }
  }
  (data.task === "model" ? modelThumbnail(data) : data.task === "drawing" ? drawingThumbnail(data) : data.task === "page" ? pageThumbnail(data) : imageThumbnail(data)).then(
    (result) => port.postMessage({ type: "done", result }, [result.image.buffer as ArrayBuffer]),
    (err: unknown) => port.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) }),
  );
}
