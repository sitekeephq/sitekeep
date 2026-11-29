/**
 * DXF normalisation for the CAD viewer (issue #216).
 *
 * dxf-viewer draws a fixed set of entity types. Rebar sheets lean on others: LEADER and
 * MULTILEADER (position arrows and notes), WIPEOUT (masks in concrete sections), IMAGE and
 * OLE2FRAME (logos in the title block), HELIX (pile stirrups), ACAD_TABLE and ARC_DIMENSION. And
 * the sheet itself (title block, notes, bending tables) lives in paper-space layouts that the
 * viewer never showed. Instead of teaching dxf-viewer every entity, the server rewrites the DXF
 * once, in the preview pipeline, into what dxf-viewer already draws; the viewer stays dumb and
 * the prebuilt scene, the browser parse and every later feature see the same drawing:
 *
 * - LEADER → LWPOLYLINE + filled arrowhead (SOLID); the note is its own MTEXT already
 * - MULTILEADER → LWPOLYLINE per leader line (with landing/dogleg) + arrowheads + MTEXT, or
 *   INSERT of the content block with its attribute values as TEXT; text underline where the
 *   style has one
 * - WIPEOUT → solid HATCH in the marker colour `WIPEOUT_COLOR`, which the viewer paints in the
 *   background colour and draws in the right order (`wipeoutBelow`, see the viewer)
 * - IMAGE / OLE2FRAME → framed placeholder with the right extents and the file name
 * - HELIX → SPLINE (a HELIX carries its full spline data)
 * - ARC_DIMENSION / ACAD_TABLE → INSERT of their anonymous block (*D… / *T…)
 * - Layouts: every paper-space layout with content becomes a block inserted once on its own
 *   layer `SK$LAYOUT$<n>` (at `anchor`, near the model, so float32 stays precise); its
 *   VIEWPORTs are dropped from the drawing, listed in `layouts` (the viewer shows the model
 *   through them) and drawn as frames on their own layer.
 *
 * Two passes over the text: `scanDxf` collects what the rewrite needs (block records, dimension
 * styles, attribute definitions, layouts, viewports, the active layout's entities, draw-order
 * votes), `rewriteDxf` emits the new text. Values are copied byte for byte (the caller reads
 * the file as latin1), so any code page survives. Pure TS: server preview worker and tests.
 * Tests: apps/server/test/viewers/dxf-normalize.test.ts.
 */
import { robustBounds } from "../coordination/cad-bounds.js";

/** Bumped when the rewrite changes: older DXF previews are built again when opened. */
export const DXF_NORMALIZE_VERSION = 1;
/** True colour of the wipeout fills; the viewer paints it in the background colour. */
export const WIPEOUT_COLOR = 0x010203;
/** Layer of the block insert that carries a layout (followed by its index). */
export const LAYOUT_LAYER_PREFIX = "SK$LAYOUT$";

export const isLayoutLayer = (name: string): boolean => name.startsWith(LAYOUT_LAYER_PREFIX);

/** A model-space window on a layout (paper units, model units). */
export interface CadViewport {
  /** Centre and size on the sheet (paper units). */
  center: [number, number];
  width: number;
  height: number;
  /** Model point at the centre of the viewport and the model height it shows. */
  viewCenter: [number, number];
  viewHeight: number;
  /** View twist, degrees. */
  twist: number;
}

/** A paper-space layout of the drawing, as the normalised DXF carries it. */
export interface CadLayout {
  name: string;
  /** Tab order (the "Model" tab is 0). */
  tab: number;
  /** Layer of the insert that carries the layout's entities (hidden in the model view). */
  layer: string;
  /** Where the layout's paper origin sits in drawing coordinates. */
  anchor: [number, number];
  /** Extents of the sheet in paper units (null when nothing on it has a location). */
  extents: { minX: number; minY: number; maxX: number; maxY: number } | null;
  viewports: CadViewport[];
}

export interface CadNormalizeInfo {
  version: number;
  /** Entities rewritten, per original type. */
  converted: Record<string, number>;
  layouts: CadLayout[];
  /** Layers drawn under the wipeouts (mostly drawn before a wipeout they overlap). */
  wipeoutBelow: string[];
}

type Pair = [number, string];
type Entity = { type: string; pairs: Pair[] };
type Pt = [number, number];

const TRANSFORMED = new Set(["LEADER", "MULTILEADER", "MLEADER", "WIPEOUT", "IMAGE", "OLE2FRAME", "HELIX", "ARC_DIMENSION", "ACAD_TABLE"]);
/** Properties every generated entity takes over from the original. */
const COMMON = new Set([8, 6, 62, 420, 370, 48, 60]);
/** Paper-space entities kept in memory for the active layout (bytes of text, about). */
const PAPER_LIMIT = 64 * 1024 * 1024;

const num = (v: string | undefined, d = 0): number => {
  const n = v === undefined ? NaN : Number.parseFloat(v);
  return Number.isFinite(n) ? n : d;
};
const int = (v: string | undefined, d = 0): number => {
  const n = v === undefined ? NaN : Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};
const fmt = (n: number): string => (Number.isFinite(n) ? String(Math.abs(n) < 1e-12 ? 0 : n) : "0");

function first(e: Entity, code: number, from = 0): string | undefined {
  for (let i = from; i < e.pairs.length; i++) if (e.pairs[i]![0] === code) return e.pairs[i]![1];
  return undefined;
}
/** Index after the `100 <marker>` subclass marker (0 when missing). */
function after(e: Entity, marker: string): number {
  const i = e.pairs.findIndex(([c, v]) => c === 100 && v.trim() === marker);
  return i < 0 ? 0 : i + 1;
}
function layerOf(e: Entity): string {
  return (first(e, 8) ?? "0").trim();
}
function common(e: Entity): Pair[] {
  const out: Pair[] = [];
  // Only the entity part (before the first subclass after AcDbEntity): XDATA and later codes are not properties.
  let subclasses = 0;
  for (const p of e.pairs) {
    if (p[0] === 100 && ++subclasses > 1) break;
    if (p[0] >= 1000) break;
    if (COMMON.has(p[0])) out.push([p[0], p[1].trim()]);
  }
  return out;
}

/** An AcCmColor raw value (MULTILEADER colours) as entity colour codes; null = the entity's own (ByBlock). */
function rawColor(v: string | undefined): Pair[] | null {
  if (v === undefined) return null;
  const u = int(v) >>> 0;
  const method = u >>> 24;
  if (method === 0xc2) return [[420, String(u & 0xffffff)]];
  if (method === 0xc3) return [[62, String(u & 0xff)]];
  if (method === 0xc0) return [[62, "256"]];
  return null;
}
function withColor(base: Pair[], color: Pair[] | null): Pair[] {
  if (!color) return base;
  return [...base.filter(([c]) => c !== 62 && c !== 420), ...color];
}

/** Points of an entity (codes 10…18 with 20…28), for extents and overlaps. */
function points(e: Entity, out: number[]): void {
  let x: number | null = null;
  let xc = 0;
  for (const [c, v] of e.pairs) {
    if (c >= 10 && c <= 18) {
      x = num(v, NaN);
      xc = c;
    } else if (c >= 20 && c <= 28 && x !== null && c === xc + 10) {
      const y = num(v, NaN);
      if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) < 1e15 && Math.abs(y) < 1e15) out.push(x, y);
      x = null;
    } else if (c >= 1000) break;
  }
}
function bboxOf(xy: number[]): [number, number, number, number] | null {
  if (!xy.length) return null;
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    a = Math.min(a, xy[i]!);
    b = Math.min(b, xy[i + 1]!);
    c = Math.max(c, xy[i]!);
    d = Math.max(d, xy[i + 1]!);
  }
  return [a, b, c, d];
}
function entityBox(e: Entity): [number, number, number, number] | null {
  const xy: number[] = [];
  points(e, xy);
  const b = bboxOf(xy);
  if (b && (e.type === "CIRCLE" || e.type === "ARC")) {
    const r = Math.abs(num(first(e, 40)));
    return [b[0] - r, b[1] - r, b[2] + r, b[3] + r];
  }
  return b;
}

/** Points of an entity as it will be drawn (rewritten types: their replacement; text labels left out). */
function shapePoints(e: Entity, scan: DxfScan, out: number[]): void {
  if (!TRANSFORMED.has(e.type)) return points(e, out);
  for (const r of rewriteEntity(e, scan) ?? []) if (r.type !== "MTEXT" && r.type !== "TEXT") points(r, out);
}

// ---------------------------------------------------------------------------------------------
// Pair reader
// ---------------------------------------------------------------------------------------------

/** Calls `fn(code, value)` for every group pair of a DXF text (any line ends; values as is). */
export function forEachPair(text: string, fn: (code: number, value: string, codeText: string) => void): void {
  let pos = 0;
  const len = text.length;
  const line = (): string | null => {
    if (pos >= len) return null;
    let end = text.indexOf("\n", pos);
    if (end < 0) end = len;
    let s = text.slice(pos, end);
    if (s.endsWith("\r")) s = s.slice(0, -1);
    pos = end + 1;
    return s;
  };
  for (;;) {
    const c = line();
    if (c === null) return;
    const v = line();
    if (v === null) return;
    fn(Number.parseInt(c, 10), v, c);
  }
}

/** Walks entities: `onEntity(entity, where)` for every entity of the BLOCKS and ENTITIES sections. */
interface Walk {
  section: string;
  /** Block being defined (BLOCKS section). */
  block: string | null;
}

// ---------------------------------------------------------------------------------------------
// Pass 1
// ---------------------------------------------------------------------------------------------

interface AttDef {
  tag: string;
  x: number;
  y: number;
  ax: number;
  ay: number;
  aligned: boolean;
  height: number;
  rotation: number;
  h: number;
  v: number;
  common: Pair[];
}

interface BlockInfo {
  base: Pt;
  attdefs: Map<string, AttDef>;
  /** Extents of the wipeouts in the block (block coordinates). */
  wipeout: [number, number, number, number] | null;
}

export interface DxfScan {
  /** Something to rewrite (else the DXF is used as it is). */
  needed: boolean;
  counts: Record<string, number>;
  blockRecords: Map<string, string>;
  dimstyles: Map<string, { asz: number; scale: number }>;
  blocks: Map<string, BlockInfo>;
  imageFiles: Map<string, string>;
  wipeoutFrame: boolean;
  metric: boolean;
  layouts: { name: string; tab: number; block: string; limits: [number, number, number, number] | null }[];
  /** Per layout block: viewports (with their layer) and the paper extents of the entities. */
  paper: Map<string, { viewports: (CadViewport & { layer: string; id: number })[]; xy: number[] }>;
  /** Active layout (*Paper_Space) entities found in the ENTITIES section (67 = 1). */
  activePaper: Entity[] | null;
  anchor: Pt;
  wipeoutBelow: string[];
  layerNames: Set<string>;
}

function readViewport(e: Entity): (CadViewport & { layer: string; id: number; on: boolean }) | null {
  const s = after(e, "AcDbViewport");
  const g = (c: number) => first(e, c, s);
  const width = num(g(40));
  const height = num(g(41));
  const viewHeight = num(g(45));
  if (!(width > 0 && height > 0 && viewHeight > 0)) return null;
  const target: Pt = [num(g(17)), num(g(27))];
  return {
    layer: layerOf(e),
    id: int(g(69), 2),
    // Status (68) and id (69) are unreliable: LibreDWG writes 0 / 0 for every viewport of an
    // inactive layout. Flag 0x20000 of code 90 is "viewport turned off".
    on: (int(g(90)) & 0x20000) === 0,
    center: [num(g(10)), num(g(20))],
    width,
    height,
    // View centre is in display coordinates around the view target (plan view).
    viewCenter: [num(g(12)) + target[0], num(g(22)) + target[1]],
    viewHeight,
    twist: num(g(51)),
  };
}

/** Pass 1: what the rewrite needs. */
export function scanDxf(text: string, opts: { decode?: (s: string) => string } = {}): DxfScan {
  const decode = opts.decode ?? ((s: string) => s);
  const scan: DxfScan = {
    needed: false,
    counts: {},
    blockRecords: new Map(),
    dimstyles: new Map(),
    blocks: new Map(),
    imageFiles: new Map(),
    wipeoutFrame: false,
    metric: true,
    layouts: [],
    paper: new Map(),
    activePaper: [],
    anchor: [0, 0],
    wipeoutBelow: [],
    layerNames: new Set(),
  };
  let paperBytes = 0;
  const modelXy: number[] = [];
  // Model-space draw order for the wipeout votes: layer index + box per entity.
  const layerIdx = new Map<string, number>();
  const layerList: string[] = [];
  const boxes: number[] = [];
  const wipeouts: { at: number; box: [number, number, number, number]; layer: number }[] = [];
  let modelCount = 0;

  const walk: Walk = { section: "", block: null };
  let cur: Entity | null = null;
  let headerVar = "";
  let sectionName = false;
  let measurement: number | null = null;

  const paperOf = (block: string) => {
    let p = scan.paper.get(block);
    if (!p) scan.paper.set(block, (p = { viewports: [], xy: [] }));
    return p;
  };

  const finish = (e: Entity) => {
    const t = e.type;
    if (walk.section === "TABLES") {
      if (t === "BLOCK_RECORD") {
        const h = first(e, 5);
        const n = first(e, 2);
        if (h && n) scan.blockRecords.set(h.trim().toUpperCase(), n.trim());
      } else if (t === "DIMSTYLE") {
        const n = first(e, 2)?.trim();
        if (n) scan.dimstyles.set(n, { asz: num(first(e, 41), NaN), scale: num(first(e, 40), 1) || 1 });
      } else if (t === "LAYER") {
        const n = first(e, 2)?.trim();
        if (n) scan.layerNames.add(n);
      }
      return;
    }
    if (walk.section === "OBJECTS") {
      if (t === "LAYOUT") {
        const s = after(e, "AcDbLayout");
        const name = decode((first(e, 1, s) ?? "").trim());
        const rec = first(e, 330, s)?.trim().toUpperCase();
        const block = rec ? scan.blockRecords.get(rec) : undefined;
        const lim: [number, number, number, number] = [num(first(e, 10, s)), num(first(e, 20, s)), num(first(e, 11, s)), num(first(e, 21, s))];
        if (block && !/^\*Model_Space$/i.test(block)) {
          scan.layouts.push({ name, tab: int(first(e, 71, s)), block, limits: lim[2] > lim[0] && lim[3] > lim[1] ? lim : null });
        }
      } else if (t === "IMAGEDEF") {
        const h = first(e, 5)?.trim().toUpperCase();
        const f = first(e, 1);
        if (h && f) scan.imageFiles.set(h, f.trim());
      } else if (t === "WIPEOUTVARIABLES") {
        scan.wipeoutFrame = int(first(e, 70, after(e, "AcDbWipeoutVariables"))) === 1;
      }
      return;
    }
    if (walk.section !== "BLOCKS" && walk.section !== "ENTITIES") return;
    if (TRANSFORMED.has(t)) {
      scan.counts[t] = (scan.counts[t] ?? 0) + 1;
      scan.needed = true;
    }
    if (walk.section === "BLOCKS") {
      const b = walk.block ? scan.blocks.get(walk.block) : undefined;
      if (!b || !walk.block) return;
      if (t === "ATTDEF") {
        const h = first(e, 5)?.trim().toUpperCase();
        const s = after(e, "AcDbText");
        const ha = int(first(e, 72, s));
        const va = int(first(e, 74));
        if (h) {
          b.attdefs.set(h, {
            tag: (first(e, 2) ?? "").trim(),
            x: num(first(e, 10, s)),
            y: num(first(e, 20, s)),
            ax: num(first(e, 11, s)),
            ay: num(first(e, 21, s)),
            aligned: ha !== 0 || va !== 0,
            height: num(first(e, 40, s), 1),
            rotation: num(first(e, 50, s)),
            h: ha,
            v: va,
            common: common(e),
          });
        }
      } else if (t === "WIPEOUT") {
        const box = bboxOf(wipeoutPolygon(e).flat());
        if (box) b.wipeout = b.wipeout ? [Math.min(b.wipeout[0], box[0]), Math.min(b.wipeout[1], box[1]), Math.max(b.wipeout[2], box[2]), Math.max(b.wipeout[3], box[3])] : box;
      }
      if (/^\*Paper_Space/i.test(walk.block)) {
        const p = paperOf(walk.block);
        if (t === "VIEWPORT") {
          const vp = readViewport(e);
          if (vp && vp.on) p.viewports.push(vp);
        } else shapePoints(e, scan, p.xy);
      }
      return;
    }
    // ENTITIES
    if (first(e, 67)?.trim() === "1") {
      const p = paperOf("*Paper_Space");
      if (t === "VIEWPORT") {
        const vp = readViewport(e);
        if (vp && vp.on) p.viewports.push(vp);
      } else shapePoints(e, scan, p.xy);
      if (scan.activePaper) {
        paperBytes += e.pairs.reduce((n, [, v]) => n + v.length + 8, 0);
        if (paperBytes > PAPER_LIMIT) scan.activePaper = null;
        else scan.activePaper.push(e);
      }
      return;
    }
    // Model space: anchor sample and draw-order votes.
    const xy: number[] = [];
    points(e, xy);
    if (xy.length >= 2) modelXy.push(xy[0]!, xy[1]!);
    const layer = layerOf(e);
    let li = layerIdx.get(layer);
    if (li === undefined) {
      li = layerList.length;
      layerIdx.set(layer, li);
      layerList.push(layer);
    }
    let box = t === "WIPEOUT" ? bboxOf(wipeoutPolygon(e).flat()) : entityBox(e);
    if (t === "WIPEOUT" && box) wipeouts.push({ at: modelCount, box, layer: li });
    if (t === "INSERT") {
      // A block with a wipeout (position bubbles) masks what is under it in the model too.
      const b = scan.blocks.get((first(e, 2) ?? "").trim());
      if (b?.wipeout && xy.length >= 2) {
        const s = Math.max(Math.abs(num(first(e, 41), 1)), Math.abs(num(first(e, 42), 1)));
        const w = b.wipeout;
        const r = s * Math.max(Math.hypot(w[0] - b.base[0], w[1] - b.base[1]), Math.hypot(w[2] - b.base[0], w[3] - b.base[1]));
        box = [xy[0]! - r, xy[1]! - r, xy[0]! + r, xy[1]! + r];
        wipeouts.push({ at: modelCount, box, layer: li });
      }
    }
    boxes.push(li, ...(box ?? [NaN, NaN, NaN, NaN]));
    modelCount++;
  };

  forEachPair(text, (code, value) => {
    const named = sectionName;
    sectionName = false;
    if (code === 0) {
      if (cur) finish(cur);
      cur = null;
      const t = value.trim();
      if (t === "SECTION") {
        sectionName = true;
        return;
      }
      if (t === "ENDSEC") {
        walk.section = "";
        return;
      }
      if (walk.section === "BLOCKS" && t === "BLOCK") {
        cur = { type: "BLOCK", pairs: [] };
        return;
      }
      if (walk.section === "BLOCKS" && t === "ENDBLK") {
        walk.block = null;
        return;
      }
      cur = { type: t, pairs: [] };
      return;
    }
    if (named && code === 2) {
      walk.section = value.trim();
      return;
    }
    if (walk.section === "HEADER") {
      if (code === 9) headerVar = value.trim();
      else if (headerVar === "$MEASUREMENT" && code === 70) measurement = int(value);
      return;
    }
    if (!cur) return;
    if (cur.type === "BLOCK") {
      if (code === 2) {
        walk.block = value.trim();
        scan.blocks.set(walk.block, { base: [0, 0], attdefs: new Map(), wipeout: null });
      } else if ((code === 10 || code === 20) && walk.block) {
        scan.blocks.get(walk.block)!.base[code === 10 ? 0 : 1] = num(value);
      }
      return;
    }
    cur.pairs.push([code, value]);
  });
  if (cur) finish(cur);
  scan.metric = measurement !== 0;

  // The layout's own sheet viewport is not a window on the model: the one with id 1, else the
  // first one (AutoCAD writes it first).
  for (const p of scan.paper.values()) {
    const sheet = p.viewports.some((v) => v.id === 1) ? p.viewports.filter((v) => v.id === 1) : p.viewports.slice(0, 1);
    p.viewports = p.viewports.filter((v) => !sheet.includes(v));
  }
  // Layouts: in tab order, only those with something on them.
  scan.layouts.sort((a, b) => a.tab - b.tab);
  scan.layouts = scan.layouts.filter((l) => {
    const p = scan.paper.get(l.block) ?? (/^\*Paper_Space$/i.test(l.block) ? scan.paper.get("*Paper_Space") : undefined);
    return !!p && (p.xy.length > 0 || p.viewports.length > 0);
  });
  if (scan.layouts.length) scan.needed = true;
  const rb = robustBounds(modelXy);
  if (rb) scan.anchor = [Math.round((rb.minX + rb.maxX) / 2), Math.round((rb.minY + rb.maxY) / 2)];

  // Votes: a layer whose entities overlapping a wipeout were mostly drawn before it goes under.
  if (wipeouts.length) {
    const below = new Array<number>(layerList.length).fill(0);
    const above = new Array<number>(layerList.length).fill(0);
    const n = boxes.length / 5;
    const step = Math.max(1, Math.ceil((n * wipeouts.length) / 50_000_000));
    for (let i = 0; i < n; i += step) {
      const li = boxes[i * 5]!;
      const x0 = boxes[i * 5 + 1]!;
      if (!Number.isFinite(x0)) continue;
      const y0 = boxes[i * 5 + 2]!;
      const x1 = boxes[i * 5 + 3]!;
      const y1 = boxes[i * 5 + 4]!;
      for (const w of wipeouts) {
        if (w.at === i || w.layer === li) continue;
        if (x1 < w.box[0] || x0 > w.box[2] || y1 < w.box[1] || y0 > w.box[3]) continue;
        if (i < w.at) below[li]!++;
        else above[li]!++;
      }
    }
    scan.wipeoutBelow = layerList.filter((_, i) => below[i]! > above[i]!).map(decode);
    scan.needed = true;
  }
  return scan;
}

// ---------------------------------------------------------------------------------------------
// Entity rewrites
// ---------------------------------------------------------------------------------------------

const rot = (p: Pt, a: number): Pt => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Pt, s: number): Pt => [a[0] * s, a[1] * s];
const len = (a: Pt): number => Math.hypot(a[0], a[1]);
const unit = (a: Pt): Pt => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l] : [1, 0];
};

function polyline(base: Pair[], pts: Pt[], closed = false): Entity {
  const pairs: Pair[] = [...base, [100, "AcDbEntity"], [100, "AcDbPolyline"], [90, String(pts.length)], [70, closed ? "1" : "0"]];
  for (const p of pts) pairs.push([10, fmt(p[0])], [20, fmt(p[1])]);
  return { type: "LWPOLYLINE", pairs };
}

/** Closed filled arrowhead with its tip at `tip`, pointing away from `from`. */
function arrow(base: Pair[], tip: Pt, from: Pt, size: number): Entity {
  const d = unit(sub(from, tip));
  const b = add(tip, mul(d, size));
  const n = mul([-d[1], d[0]], size / 6);
  const p1 = add(b, n);
  const p2 = sub(b, n);
  return {
    type: "SOLID",
    pairs: [...base, [100, "AcDbEntity"], [100, "AcDbTrace"], [10, fmt(tip[0])], [20, fmt(tip[1])], [11, fmt(p1[0])], [21, fmt(p1[1])], [12, fmt(p2[0])], [22, fmt(p2[1])], [13, fmt(p2[0])], [23, fmt(p2[1])]],
  };
}

function mtext(base: Pair[], at: Pt, height: number, content: string, opts: { width?: number; attach?: number; dir?: Pt } = {}): Entity {
  const pairs: Pair[] = [...base, [100, "AcDbEntity"], [100, "AcDbMText"], [10, fmt(at[0])], [20, fmt(at[1])], [40, fmt(height)]];
  if (opts.width && opts.width > 0) pairs.push([41, fmt(opts.width)]);
  pairs.push([71, String(opts.attach ?? 1)]);
  // Values longer than 250 characters go in 3-chunks, the rest in 1.
  let rest = content;
  while (rest.length > 250) {
    pairs.push([3, rest.slice(0, 250)]);
    rest = rest.slice(250);
  }
  pairs.push([1, rest]);
  if (opts.dir) pairs.push([11, fmt(opts.dir[0])], [21, fmt(opts.dir[1])], [31, "0"]);
  return { type: "MTEXT", pairs };
}

/** Dimension-style overrides in a LEADER's XDATA (ACAD DSTYLE: 1070 code, then its value). */
function dstyleOverrides(e: Entity): Map<number, number> {
  const out = new Map<number, number>();
  let inAcad = false;
  let inDstyle = false;
  let code: number | null = null;
  for (const [c, v] of e.pairs) {
    if (c === 1001) {
      inAcad = v.trim() === "ACAD";
      inDstyle = false;
    } else if (inAcad && c === 1000 && v.trim() === "DSTYLE") inDstyle = true;
    else if (inDstyle && c === 1070 && code === null) code = int(v);
    else if (inDstyle && code !== null && (c === 1040 || c === 1070)) {
      out.set(code, num(v));
      code = null;
    } else if (inDstyle && code !== null) code = null;
  }
  return out;
}

function leader(e: Entity, scan: DxfScan): Entity[] {
  const s = after(e, "AcDbLeader");
  const verts: Pt[] = [];
  let x: number | null = null;
  for (let i = s; i < e.pairs.length; i++) {
    const [c, v] = e.pairs[i]!;
    if (c >= 1000) break;
    if (c === 10) x = num(v);
    else if (c === 20 && x !== null) {
      verts.push([x, num(v)]);
      x = null;
    }
  }
  if (verts.length < 2) return [];
  const base = common(e);
  const out = [polyline(base, verts)];
  if (int(first(e, 71, s), 1) !== 0) {
    const style = scan.dimstyles.get((first(e, 3, s) ?? "").trim());
    const ov = dstyleOverrides(e);
    const asz = ov.get(41) ?? (Number.isFinite(style?.asz) ? style!.asz : scan.metric ? 2.5 : 0.18);
    const scale = ov.get(40) || style?.scale || 1;
    const size = asz * scale;
    if (size > 0 && len(sub(verts[1]!, verts[0]!)) > size) out.push(arrow(base, verts[0]!, verts[1]!, size));
  }
  return out;
}

interface MlLeader {
  last: Pt | null;
  dog: Pt;
  dogLen: number;
  vertical: boolean;
  lines: Pt[][];
}

/** Rough width of an MTEXT value (formatting codes stripped), for underlines. */
function textWidth(content: string, height: number): number {
  const lines = content
    .replace(/\\[ACcFfHhQqTtWwp][^;\\]*;/g, "")
    .replace(/\\[LlOoKk]/g, "")
    .replace(/[{}]/g, "")
    .split(/\\P/);
  return Math.max(0, ...lines.map((l) => l.length)) * height * 0.8;
}

function multileader(e: Entity, scan: DxfScan): Entity[] {
  const ctx = new Map<number, string>();
  const top = new Map<number, string>();
  const attribs: { handle: string; text: string }[] = [];
  const leaders: MlLeader[] = [];
  let inCtx = false;
  let done = false;
  let ld: MlLeader | null = null;
  let line: Pt[] | null = null;
  let x: number | null = null;
  let lx: number | null = null;
  let dx: number | null = null;
  let pendingAttr: string | null = null;
  for (let i = after(e, "AcDbMLeader"); i < e.pairs.length; i++) {
    const [c, raw] = e.pairs[i]!;
    const v = c === 304 || c === 302 ? raw : raw.trim();
    if (c >= 1000) break;
    if (c === 300 && v === "CONTEXT_DATA{") {
      inCtx = true;
      continue;
    }
    if (inCtx && !done) {
      if (c === 302 && v.trim() === "LEADER{") {
        ld = { last: null, dog: [1, 0], dogLen: 0, vertical: false, lines: [] };
        leaders.push(ld);
        continue;
      }
      if (ld && c === 304 && v.trim() === "LEADER_LINE{") {
        line = [];
        ld.lines.push(line);
        continue;
      }
      if (line && c === 305) {
        line = null;
        continue;
      }
      if (ld && c === 303) {
        ld = null;
        continue;
      }
      if (c === 301) {
        inCtx = false;
        done = true;
        continue;
      }
      if (line) {
        if (c === 10) x = num(v);
        else if (c === 20 && x !== null) {
          line.push([x, num(v)]);
          x = null;
        }
      } else if (ld) {
        if (c === 10) lx = num(v);
        else if (c === 20 && lx !== null) ld.last = [lx, num(v)];
        else if (c === 11) dx = num(v);
        else if (c === 21 && dx !== null) ld.dog = [dx, num(v)];
        else if (c === 40) ld.dogLen = num(v);
        else if (c === 271) ld.vertical = int(v) === 1;
      } else if (!ctx.has(c)) ctx.set(c, v);
      continue;
    }
    if (!done) continue;
    // After the context: style overrides and attribute values (330 ATTDEF, 177, 44, 302 text).
    if (c === 330) pendingAttr = v.toUpperCase();
    else if (c === 302 && pendingAttr) {
      attribs.push({ handle: pendingAttr, text: v });
      pendingAttr = null;
    } else if (!top.has(c)) top.set(c, v);
  }
  const base = common(e);
  const out: Entity[] = [];
  const scale = num(ctx.get(40), 1) || 1;
  const arrowSize = num(ctx.get(140)) || num(top.get(42)) * scale || (scan.metric ? 4 : 0.18) * scale;
  const leaderType = int(top.get(170), 1);
  const hasDogleg = int(top.get(291), 1) !== 0 && leaderType !== 2;
  const lineBase = withColor(base, rawColor(top.get(91)));
  const textHeight = num(ctx.get(41), 2.5 * scale);
  const content = ctx.get(304) ?? "";
  const hasText = int(ctx.get(290)) === 1 || (int(top.get(172), 2) === 2 && content !== "" && int(ctx.get(296)) !== 1);
  const textAt: Pt = [num(ctx.get(12)), num(ctx.get(22))];
  const dir: Pt = ctx.has(13) ? [num(ctx.get(13), 1), num(ctx.get(23))] : [1, 0];
  const landingGap = num(ctx.get(145));
  const underline = (t: number) => t === 5 || t === 6 || t === 8;

  if (leaderType !== 0) {
    for (const l of leaders) {
      const dog = mul(unit(l.dog), l.dogLen);
      for (const ln of l.lines) {
        const verts = [...ln];
        if (l.last) {
          if (!l.vertical) {
            if (hasDogleg) verts.push(l.last);
            verts.push(add(l.last, dog));
          } else verts.push(l.last);
        }
        if (verts.length < 2) continue;
        out.push(polyline(lineBase, verts));
        const seg = len(sub(verts[1]!, verts[0]!));
        if (arrowSize > 0 && seg > arrowSize * 2) out.push(arrow(lineBase, verts[0]!, verts[1]!, arrowSize));
      }
      // Text underline (attachment "underline bottom/top line"): from the connection point across the text.
      if (hasText && l.last && !l.vertical) {
        const cp = add(l.last, mul(unit(l.dog), l.dogLen));
        const left = underline(int(ctx.get(174)));
        const right = underline(int(ctx.get(175)));
        if (left || right) {
          const d = unit(dir);
          const isLeft = (cp[0] - textAt[0]) * d[0] + (cp[1] - textAt[1]) * d[1] < 0;
          if ((isLeft && left) || (!isLeft && right)) {
            const w = (num(ctx.get(43)) || textWidth(content, textHeight)) + landingGap;
            out.push(polyline(lineBase, [cp, add(cp, mul(d, isLeft ? w : -w))]));
          }
        }
      }
    }
  }
  if (hasText && content) {
    out.push(mtext(withColor(base, rawColor(ctx.get(90)) ?? rawColor(top.get(92))), textAt, textHeight, content, { width: num(ctx.get(43)), attach: int(ctx.get(171), 1), dir }));
  }
  const blockHandle = (ctx.get(341) ?? top.get(344))?.toUpperCase();
  const blockName = blockHandle ? scan.blockRecords.get(blockHandle) : undefined;
  if (blockName && (int(ctx.get(296)) === 1 || int(top.get(172)) === 1)) {
    const at: Pt = [num(ctx.get(15)), num(ctx.get(25))];
    const sx = num(ctx.get(16), 1) || 1;
    const sy = num(ctx.get(26), 1) || 1;
    const r = num(ctx.get(46));
    const bb = withColor(base, rawColor(ctx.get(93)) ?? rawColor(top.get(93)));
    out.push({
      type: "INSERT",
      pairs: [...bb, [100, "AcDbEntity"], [100, "AcDbBlockReference"], [2, blockName], [10, fmt(at[0])], [20, fmt(at[1])], [30, "0"], [41, fmt(sx)], [42, fmt(sy)], [43, "1"], [50, fmt((r * 180) / Math.PI)]],
    });
    const blk = scan.blocks.get(blockName);
    for (const a of attribs) {
      const def = blk?.attdefs.get(a.handle);
      if (!blk || !def) continue;
      const local = sub(def.aligned ? [def.ax, def.ay] : [def.x, def.y], blk.base);
      const p = add(at, rot([local[0] * sx, local[1] * sy], r));
      const tb = def.common.filter(([c]) => c !== 8);
      out.push({
        type: "TEXT",
        pairs: [
          ...withColor(base.filter(([c]) => c === 8), null),
          ...tb,
          [100, "AcDbEntity"],
          [100, "AcDbText"],
          [10, fmt(p[0])],
          [20, fmt(p[1])],
          [40, fmt(def.height * sy)],
          [1, a.text],
          [50, fmt(def.rotation + (r * 180) / Math.PI)],
          [72, String(def.h)],
          [11, fmt(p[0])],
          [21, fmt(p[1])],
          [100, "AcDbText"],
          [73, String(def.v)],
        ],
      });
    }
  }
  return out;
}

/** WIPEOUT / IMAGE clip polygon in drawing coordinates (the full picture when it has no clip boundary). */
function wipeoutPolygon(e: Entity): Pt[] {
  // The image data follows AcDbRasterImage (LibreDWG, AutoCAD) or AcDbWipeout alone (some writers).
  const s = e.pairs.findIndex(([c, v]) => c === 100 && (v.trim() === "AcDbRasterImage" || v.trim() === "AcDbWipeout")) + 1;
  const g = (c: number, d = 0) => num(first(e, c, s), d);
  const ins: Pt = [g(10), g(20)];
  const u: Pt = [g(11), g(21)];
  const v: Pt = [g(12), g(22)];
  const w = g(13, 1) || 1;
  const h = g(23, 1) || 1;
  const verts: Pt[] = [];
  let x: number | null = null;
  for (let i = s; i < e.pairs.length; i++) {
    const [c, val] = e.pairs[i]!;
    if (c >= 1000) break;
    if (c === 14) x = num(val);
    else if (c === 24 && x !== null) {
      verts.push([x, num(val)]);
      x = null;
    }
  }
  // Pixel coordinates (image: from the upper left pixel centre; wipeout: -0.5…0.5) to drawing.
  const map = (p: Pt): Pt => add(add(ins, mul(u, p[0] + 0.5)), mul(v, h - p[1] - 0.5));
  let poly: Pt[];
  if (verts.length >= 3) poly = verts.map(map);
  else if (verts.length === 2) {
    const [a, b] = verts as [Pt, Pt];
    poly = ([a, [b[0], a[1]], b, [a[0], b[1]]] as Pt[]).map(map);
  } else poly = [ins, add(ins, mul(u, w)), add(add(ins, mul(u, w)), mul(v, h)), add(ins, mul(v, h))];
  if (poly.length > 3) {
    const a = poly[0]!;
    const b = poly[poly.length - 1]!;
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) poly.pop();
  }
  return poly;
}

function wipeout(e: Entity, scan: DxfScan): Entity[] {
  const poly = wipeoutPolygon(e);
  if (poly.length < 3) return [];
  const base = common(e);
  const fill: Pair[] = [...base.filter(([c]) => c !== 62 && c !== 420), [420, String(WIPEOUT_COLOR)], [100, "AcDbEntity"], [100, "AcDbHatch"]];
  fill.push([10, "0"], [20, "0"], [30, "0"], [210, "0"], [220, "0"], [230, "1"], [2, "SOLID"], [70, "1"], [71, "0"], [91, "1"], [92, "3"], [72, "0"], [73, "1"], [93, String(poly.length)]);
  for (const p of poly) fill.push([10, fmt(p[0])], [20, fmt(p[1])]);
  fill.push([97, "0"], [75, "0"], [76, "1"], [98, "0"]);
  const out: Entity[] = [{ type: "HATCH", pairs: fill }];
  if (scan.wipeoutFrame) out.push(polyline(base, poly, true));
  return out;
}

function picture(e: Entity, scan: DxfScan): Entity[] {
  const base = common(e);
  let poly: Pt[];
  let label: string;
  if (e.type === "OLE2FRAME") {
    const s = after(e, "AcDbOle2Frame");
    const a: Pt = [num(first(e, 10, s)), num(first(e, 20, s))];
    const b: Pt = [num(first(e, 11, s)), num(first(e, 21, s))];
    poly = [
      [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
      [Math.max(a[0], b[0]), Math.min(a[1], b[1])],
      [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
      [Math.min(a[0], b[0]), Math.max(a[1], b[1])],
    ];
    label = "OLE";
  } else {
    poly = wipeoutPolygon({ type: "IMAGE", pairs: e.pairs });
    const def = first(e, 340, after(e, "AcDbRasterImage"))?.trim().toUpperCase();
    const file = def ? scan.imageFiles.get(def) : undefined;
    label = file ? (file.split(/[\\/]/).pop() ?? file) : "IMAGE";
  }
  if (poly.length < 3) return [];
  const box = bboxOf(poly.flat())!;
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  if (!(w > 0 && h > 0)) return [];
  const centre: Pt = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const height = Math.min(h * 0.2, (w * 0.9) / Math.max(4, label.length * 0.8));
  return [polyline(base, poly, true), polyline(base, [poly[0]!, poly[2]!]), mtext(base, centre, height, `[${label}]`, { attach: 5 })];
}

function helix(e: Entity): Entity[] {
  const cut = e.pairs.findIndex(([c, v]) => c === 100 && v.trim() === "AcDbHelix");
  if (cut < 0 || !e.pairs.some(([c, v]) => c === 100 && v.trim() === "AcDbSpline")) return [];
  return [{ type: "SPLINE", pairs: e.pairs.slice(0, cut) }];
}

/** ARC_DIMENSION / ACAD_TABLE: their anonymous block, inserted (dimension blocks are in drawing coordinates). */
function blockRef(e: Entity): Entity[] {
  const block = first(e, 2)?.trim();
  if (!block) return [];
  const base = common(e);
  let at: Pt = [0, 0];
  let angle = 0;
  if (e.type === "ACAD_TABLE") {
    const s = after(e, "AcDbBlockReference");
    at = [num(first(e, 10, s)), num(first(e, 20, s))];
    const t = after(e, "AcDbTable");
    if (t) angle = (Math.atan2(num(first(e, 21, t)), num(first(e, 11, t), 1)) * 180) / Math.PI;
  }
  return [{ type: "INSERT", pairs: [...base, [100, "AcDbEntity"], [100, "AcDbBlockReference"], [2, block], [10, fmt(at[0])], [20, fmt(at[1])], [30, "0"], [50, fmt(angle)]] }];
}

/** The rewrite of one entity; null keeps it as it is. */
export function rewriteEntity(e: Entity, scan: DxfScan): Entity[] | null {
  switch (e.type) {
    case "LEADER":
      return leader(e, scan);
    case "MULTILEADER":
    case "MLEADER":
      return multileader(e, scan);
    case "WIPEOUT":
      return wipeout(e, scan);
    case "IMAGE":
    case "OLE2FRAME":
      return picture(e, scan);
    case "HELIX":
      return helix(e);
    case "ARC_DIMENSION":
    case "ACAD_TABLE":
      return blockRef(e);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Pass 2
// ---------------------------------------------------------------------------------------------

/**
 * Pass 2: writes the normalised DXF through `write` (text chunks, values unchanged). Returns
 * what the viewer needs to know (`CadNormalizeInfo`).
 */
export function rewriteDxf(text: string, scan: DxfScan, write: (chunk: string) => void): CadNormalizeInfo {
  let buf: string[] = [];
  let size = 0;
  const flush = () => {
    if (buf.length) write(buf.join(""));
    buf = [];
    size = 0;
  };
  const out = (code: string | number, value: string) => {
    const s = `${code}\n${value}\n`;
    buf.push(s);
    size += s.length;
    if (size > 1 << 20) flush();
  };
  const converted: Record<string, number> = {};
  const emit = (e: Entity, codes?: string[], stripPaper = false) => {
    out(0, e.type);
    e.pairs.forEach(([c, v], i) => {
      if (stripPaper && c === 67) return;
      out(codes?.[i] ?? c, v);
    });
  };
  const emitRewritten = (e: Entity, codes: string[], stripPaper: boolean, inLayout: boolean) => {
    if (inLayout && e.type === "VIEWPORT") return;
    const r = rewriteEntity(e, scan);
    if (r === null) return emit(e, codes, stripPaper);
    converted[e.type] = (converted[e.type] ?? 0) + 1;
    for (const n of r) emit(n, undefined, stripPaper);
  };

  // Layouts: block, layer, viewports.
  const activeMoved = scan.activePaper !== null;
  const layouts = scan.layouts
    .filter((l) => !/^\*Paper_Space$/i.test(l.block) || activeMoved)
    .map((l, i) => {
      const p = scan.paper.get(l.block) ?? scan.paper.get("*Paper_Space")!;
      const xy = [...p.xy];
      for (const v of p.viewports) xy.push(v.center[0] - v.width / 2, v.center[1] - v.height / 2, v.center[0] + v.width / 2, v.center[1] + v.height / 2);
      const b = bboxOf(xy);
      const extents = b ? { minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] } : l.limits ? { minX: l.limits[0], minY: l.limits[1], maxX: l.limits[2], maxY: l.limits[3] } : null;
      return { ...l, layer: `${LAYOUT_LAYER_PREFIX}${i + 1}`, viewports: p.viewports, extents };
    });
  const byBlock = new Map(layouts.map((l) => [l.block.toLowerCase(), l]));
  const frames = (l: (typeof layouts)[number]) => {
    for (const v of l.viewports) {
      const [cx, cy] = v.center;
      const hw = v.width / 2;
      const hh = v.height / 2;
      emit(polyline([[8, v.layer]], [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]], true));
    }
  };
  const emitted = new Set<string>();

  let section = "";
  let sectionName = false;
  let table = "";
  let block: string | null = null;
  let cur: Entity | null = null;
  let codes: string[] = [];
  const finishEntity = () => {
    if (!cur) return;
    const e = cur;
    cur = null;
    if (section === "ENTITIES") {
      const paper = first(e, 67)?.trim() === "1";
      if (paper && activeMoved && byBlock.has("*paper_space")) return; // moved into the layout block
      emitRewritten(e, codes, false, false);
    } else emitRewritten(e, codes, false, !!block && byBlock.has(block.toLowerCase()));
  };

  forEachPair(text, (code, value, codeText) => {
    const named = sectionName;
    sectionName = false;
    if (code === 0) {
      finishEntity();
      const t = value.trim();
      if (t === "SECTION") sectionName = true;
      if (section === "TABLES" && t === "ENDTAB" && table === "LAYER") {
        for (const l of layouts) {
          out(0, "LAYER");
          out(100, "AcDbSymbolTableRecord");
          out(100, "AcDbLayerTableRecord");
          out(2, l.layer);
          out(70, "0");
          out(62, "7");
          out(6, "Continuous");
        }
      }
      if (section === "TABLES" && t === "TABLE") table = "";
      if (t === "ENDSEC") {
        if (section === "BLOCKS") {
          // A layout block the drawing lacks (the active one normally has an empty BLOCK).
          for (const l of layouts) {
            if (emitted.has(l.block.toLowerCase())) continue;
            out(0, "BLOCK");
            out(8, "0");
            out(2, l.block);
            out(70, "0");
            out(10, "0");
            out(20, "0");
            out(30, "0");
            out(3, l.block);
            injectLayout(l);
            out(0, "ENDBLK");
            out(8, "0");
            emitted.add(l.block.toLowerCase());
          }
        }
        if (section === "ENTITIES") {
          for (const l of layouts) {
            out(0, "INSERT");
            out(8, l.layer);
            out(100, "AcDbEntity");
            out(100, "AcDbBlockReference");
            out(2, l.block);
            out(10, fmt(scan.anchor[0]));
            out(20, fmt(scan.anchor[1]));
            out(30, "0");
          }
        }
        section = "";
        out(codeText, value);
        return;
      }
      if (section === "BLOCKS" && t === "ENDBLK") {
        const l = block ? byBlock.get(block.toLowerCase()) : undefined;
        if (l) injectLayout(l);
        block = null;
        out(codeText, value);
        return;
      }
      if ((section === "BLOCKS" || section === "ENTITIES") && t !== "SECTION" && t !== "BLOCK") {
        cur = { type: t, pairs: [] };
        codes = [];
        return;
      }
      out(codeText, value);
      return;
    }
    if (named && code === 2) section = value.trim();
    if (section === "TABLES" && code === 2 && !table) table = value.trim();
    if (cur) {
      cur.pairs.push([code, value]);
      codes.push(codeText);
      return;
    }
    if (section === "BLOCKS" && code === 2 && block === null) {
      block = value.trim();
      emitted.add(block.toLowerCase());
    }
    out(codeText, value);
  });
  finishEntity();
  flush();

  function injectLayout(l: (typeof layouts)[number]) {
    if (/^\*Paper_Space$/i.test(l.block) && scan.activePaper) {
      for (const e of scan.activePaper) {
        if (e.type === "VIEWPORT") continue;
        const r = rewriteEntity(e, scan);
        if (r === null) emit(e, undefined, true);
        else {
          converted[e.type] = (converted[e.type] ?? 0) + 1;
          for (const n of r) emit(n, undefined, true);
        }
      }
    }
    frames(l);
  }

  return {
    version: DXF_NORMALIZE_VERSION,
    converted,
    layouts: layouts.map((l) => ({
      name: l.name,
      tab: l.tab,
      layer: l.layer,
      anchor: scan.anchor,
      extents: l.extents,
      viewports: l.viewports.map((v) => ({ center: v.center, width: v.width, height: v.height, viewCenter: v.viewCenter, viewHeight: v.viewHeight, twist: v.twist })),
    })),
    wipeoutBelow: scan.wipeoutBelow,
  };
}

/** Both passes on a text in memory (tests and small drawings). */
export function normalizeDxfText(text: string, opts: { decode?: (s: string) => string } = {}): { text: string; info: CadNormalizeInfo | null } {
  const scan = scanDxf(text, opts);
  if (!scan.needed) return { text, info: null };
  const parts: string[] = [];
  const info = rewriteDxf(text, scan, (c) => parts.push(c));
  return { text: parts.join(""), info };
}
