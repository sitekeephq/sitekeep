/**
 * Markup shapes drawn on top of a PDF page. Shapes are stored in PDF user space and converted
 * to page pixels with the pdf.js viewport, so they follow zoom and page rotation.
 */
import { measureValue, type MarkupShape, type PdfPoint } from "@sitekeep/shared";
import { i18n } from "../i18n";
import { formatNumber } from "../shared/lib/format";

export type Px = [number, number];

export interface Projection {
  /** PDF user space → page pixels. */
  toPx(p: PdfPoint): Px;
  /** Page pixels → PDF user space. */
  toPdf(p: Px): PdfPoint;
  /** Pixels per PDF point. */
  scale: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Translation keys of the shape names (documents namespace). */
export const SHAPE_LABEL_KEYS = {
  pen: "documents:shapes.pen",
  rect: "documents:shapes.rect",
  cloud: "documents:shapes.cloud",
  arrow: "documents:shapes.arrow",
  text: "documents:shapes.text",
  pin: "documents:shapes.pin",
  highlight: "documents:shapes.highlight",
  polyline: "documents:shapes.polyline",
  stamp: "documents:shapes.stamp",
  measure: "documents:shapes.measure",
  scale: "documents:shapes.scale",
} as const satisfies Record<MarkupShape["type"], string>;

function boxOf(a: Px, b: Px): Box {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

/** Height of a pin in page pixels at scale 1. */
export const PIN_HEIGHT = 30;

/** Bounding box of a shape in page pixels. */
export function shapeBox(shape: MarkupShape, pr: Projection): Box {
  switch (shape.type) {
    case "pen": {
      const pts = shape.points.map(pr.toPx);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case "text": {
      const [x, y] = pr.toPx(shape.at);
      const lines = shape.text.split("\n");
      const size = shape.size * pr.scale;
      return { x, y, w: Math.max(...lines.map((l) => l.length)) * size * 0.58, h: lines.length * size * 1.2 };
    }
    case "pin": {
      // The pin is a drop whose tip is at the point; its box covers the drop.
      const [x, y] = pr.toPx(shape.at);
      const h = PIN_HEIGHT * Math.max(1, pr.scale);
      return { x: x - h / 3, y: y - h, w: (h * 2) / 3, h };
    }
    case "highlight":
    case "polyline":
    case "measure": {
      const pts = shape.points.map(pr.toPx);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case "stamp": {
      const [x, y] = pr.toPx(shape.at);
      const size = shape.size * pr.scale;
      const w = Math.max(stampLabel(shape.stamp).length * size * 0.62, shape.note.length * size * 0.32) + size;
      return { x, y, w, h: size * 2.1 };
    }
    case "scale": {
      if (!shape.from || !shape.to) {
        return { x: 0, y: 0, w: 0, h: 0 };
      }
      return boxOf(pr.toPx(shape.from), pr.toPx(shape.to));
    }
    default:
      return boxOf(pr.toPx(shape.from), pr.toPx(shape.to));
  }
}

/** Stamp word in the reader's language. */
export function stampLabel(stamp: string): string {
  return i18n.t(`documents:stamps.${stamp}`, { defaultValue: stamp });
}

/** "12,35 m", "4,20 m²", or paper size "35,2 mm" when the page has no scale. */
export function formatMeasure(shape: Extract<MarkupShape, { type: "measure" }>, metresPerUnit: number | null): string {
  const { value, unit } = measureValue(shape, metresPerUnit);
  const digits = unit === "m" || unit === "m2" ? 2 : 1;
  const n = formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n} ${unit === "m2" ? "m²" : unit === "mm2" ? "mm²" : unit}`;
}

/** "1:100" or "5,00 m" for a scale shape. */
export function formatScale(shape: Extract<MarkupShape, { type: "scale" }>): string {
  if (shape.ratio) return `1:${formatNumber(shape.ratio, { maximumFractionDigits: 0, useGrouping: false })}`;
  if (shape.from && shape.to) {
    const len = Math.hypot(shape.to[0] - shape.from[0], shape.to[1] - shape.from[1]) * shape.metresPerUnit;
    return `${formatNumber(len, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
  }
  return "";
}

const STAMP_COLOURS: Record<string, string> = {
  approved: "#12b76a",
  approved_with_comments: "#f79009",
  revise: "#dc6803",
  rejected: "#d92d20",
  reviewed: "#2e90fa",
  for_information: "#1f4e79",
  void: "#667085",
};

/** Default colour of a stamp kind. */
export function stampColour(stamp: string): string {
  return STAMP_COLOURS[stamp] ?? "#d92d20";
}

function Label({ at, text, size }: { at: Px; text: string; size: number }) {
  const w = text.length * size * 0.6 + 8;
  return (
    <g pointerEvents="none">
      <rect x={at[0] - w / 2} y={at[1] - size - 6} width={w} height={size + 6} rx={3} fill="#101828" fillOpacity={0.85} />
      <text x={at[0]} y={at[1] - 6} fontSize={size} fill="#fff" textAnchor="middle" style={{ fontFamily: "Segoe UI, Arial, sans-serif" }}>
        {text}
      </text>
    </g>
  );
}

export function unionBox(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: r - x, h: bottom - y };
}

/** Revision cloud: arcs bulging outwards along the rectangle, drawn clockwise. */
function cloudPath(b: Box, step: number): string {
  const pts: Px[] = [];
  const edge = (x1: number, y1: number, x2: number, y2: number) => {
    const n = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1) / step));
    for (let i = 0; i < n; i++) pts.push([x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n]);
  };
  edge(b.x, b.y, b.x + b.w, b.y);
  edge(b.x + b.w, b.y, b.x + b.w, b.y + b.h);
  edge(b.x + b.w, b.y + b.h, b.x, b.y + b.h);
  edge(b.x, b.y + b.h, b.x, b.y);
  let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
  for (let i = 1; i <= pts.length; i++) {
    const p = pts[i % pts.length]!;
    const q = pts[i - 1]!;
    const r = Math.max(1, Math.hypot(p[0] - q[0], p[1] - q[1]) / 2);
    d += ` A ${r} ${r} 0 0 1 ${p[0]} ${p[1]}`;
  }
  return `${d} Z`;
}

function arrowHead(from: Px, to: Px, size: number): string {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const p1: Px = [to[0] - size * Math.cos(a - 0.45), to[1] - size * Math.sin(a - 0.45)];
  const p2: Px = [to[0] - size * Math.cos(a + 0.45), to[1] - size * Math.sin(a + 0.45)];
  return `${to[0]},${to[1]} ${p1[0]},${p1[1]} ${p2[0]},${p2[1]}`;
}

/**
 * SVG for one shape. `hit` adds a wide invisible stroke so thin lines are easy to click.
 */
export function ShapeSvg({
  shape,
  pr,
  hit,
  metresPerUnit = null,
}: {
  shape: MarkupShape;
  pr: Projection;
  hit?: boolean;
  /** Scale of the page, for measurement labels (null: paper millimetres). */
  metresPerUnit?: number | null;
}) {
  const sw = Math.max(1, shape.width * pr.scale);
  const common = { stroke: shape.color, strokeWidth: sw, fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const hitProps = hit
    ? { stroke: "#000", strokeOpacity: 0, strokeWidth: Math.max(12, sw + 8), fill: "none", pointerEvents: "stroke" as const }
    : null;
  switch (shape.type) {
    case "pen": {
      const points = shape.points.map((p) => pr.toPx(p).join(",")).join(" ");
      return (
        <>
          <polyline points={points} {...common} />
          {hitProps && <polyline points={points} {...hitProps} />}
        </>
      );
    }
    case "rect": {
      const b = boxOf(pr.toPx(shape.from), pr.toPx(shape.to));
      return (
        <>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} {...common} />
          {hitProps && <rect x={b.x} y={b.y} width={b.w} height={b.h} {...hitProps} />}
        </>
      );
    }
    case "cloud": {
      const b = boxOf(pr.toPx(shape.from), pr.toPx(shape.to));
      const d = cloudPath(b, Math.max(6, Math.min(14 * pr.scale, Math.min(b.w, b.h) / 2 || 6)));
      return (
        <>
          <path d={d} {...common} />
          {hitProps && <path d={d} {...hitProps} />}
        </>
      );
    }
    case "arrow": {
      const a = pr.toPx(shape.from);
      const b = pr.toPx(shape.to);
      const head = arrowHead(a, b, Math.max(8, sw * 4));
      return (
        <>
          <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...common} />
          <polygon points={head} fill={shape.color} stroke={shape.color} strokeWidth={sw} strokeLinejoin="round" />
          {hitProps && <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...hitProps} />}
        </>
      );
    }
    case "pin": {
      const [x, y] = pr.toPx(shape.at);
      const h = PIN_HEIGHT * Math.max(1, pr.scale);
      const r = h / 3;
      const cy = y - h + r;
      return (
        <>
          <path d={`M ${x} ${y} C ${x - r * 1.6} ${y - h * 0.45} ${x - r} ${cy - r} ${x} ${cy - r} C ${x + r} ${cy - r} ${x + r * 1.6} ${y - h * 0.45} ${x} ${y} Z`} fill={shape.color} stroke="#fff" strokeWidth={1.5} />
          <circle cx={x} cy={cy} r={r * 0.4} fill="#fff" />
          {hit && <rect x={x - r} y={y - h} width={r * 2} height={h} fill="#000" fillOpacity={0} pointerEvents="all" />}
        </>
      );
    }
    case "highlight": {
      const points = shape.points.map((p) => pr.toPx(p).join(",")).join(" ");
      const hw = Math.max(6, shape.width * pr.scale);
      return (
        <>
          <polyline points={points} stroke={shape.color} strokeOpacity={0.35} strokeWidth={hw} fill="none" strokeLinecap="butt" strokeLinejoin="round" style={{ mixBlendMode: "multiply" }} />
          {hitProps && <polyline points={points} {...hitProps} strokeWidth={Math.max(12, hw)} />}
        </>
      );
    }
    case "polyline": {
      const points = shape.points.map((p) => pr.toPx(p).join(",")).join(" ");
      const El = shape.closed ? "polygon" : "polyline";
      return (
        <>
          <El points={points} {...common} />
          {hitProps && <El points={points} {...hitProps} />}
        </>
      );
    }
    case "measure": {
      const pts = shape.points.map(pr.toPx);
      const points = pts.map((p) => p.join(",")).join(" ");
      const El = shape.area ? "polygon" : "polyline";
      const fontSize = Math.max(11, 11 * Math.min(pr.scale, 1.6));
      // Label: centre of the polygon, or the middle of the middle segment.
      let at: Px;
      if (shape.area) at = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
      else {
        const i = Math.max(1, Math.floor(pts.length / 2));
        at = [(pts[i - 1]![0] + pts[i]![0]) / 2, (pts[i - 1]![1] + pts[i]![1]) / 2];
      }
      return (
        <>
          <El points={points} {...common} fill={shape.area ? shape.color : "none"} fillOpacity={shape.area ? 0.12 : undefined} strokeDasharray={`${sw * 4} ${sw * 2}`} />
          {pts.map((p, i) => (
            <circle key={i} cx={p[0]} cy={p[1]} r={Math.max(2.5, sw * 1.2)} fill={shape.color} />
          ))}
          {pts.length >= 2 && <Label at={at} text={formatMeasure(shape, metresPerUnit)} size={fontSize} />}
          {hitProps && <El points={points} {...hitProps} />}
        </>
      );
    }
    case "scale": {
      if (!shape.from || !shape.to) return null;
      const a = pr.toPx(shape.from);
      const b = pr.toPx(shape.to);
      const fontSize = Math.max(11, 11 * Math.min(pr.scale, 1.6));
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
      const tick = 6;
      const tk = (p: Px) => (
        <line x1={p[0] + Math.cos(ang) * tick} y1={p[1] + Math.sin(ang) * tick} x2={p[0] - Math.cos(ang) * tick} y2={p[1] - Math.sin(ang) * tick} {...common} />
      );
      return (
        <>
          <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...common} strokeDasharray="2 4" />
          {tk(a)}
          {tk(b)}
          <Label at={[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]} text={`⇔ ${formatScale(shape)}`} size={fontSize} />
          {hitProps && <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...hitProps} />}
        </>
      );
    }
    case "stamp": {
      const box = shapeBox(shape, pr);
      const size = shape.size * pr.scale;
      return (
        <g transform={`rotate(-4 ${box.x + box.w / 2} ${box.y + box.h / 2})`}>
          <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={size * 0.25} fill="#fff" fillOpacity={0.6} stroke={shape.color} strokeWidth={Math.max(1.5, size * 0.12)} />
          <text x={box.x + box.w / 2} y={box.y + size * 1.05} fontSize={size} fontWeight={800} fill={shape.color} textAnchor="middle" style={{ fontFamily: "Segoe UI, Arial, sans-serif", letterSpacing: 1 }}>
            {stampLabel(shape.stamp).toLocaleUpperCase(i18n.language === "tr" ? "tr-TR" : undefined)}
          </text>
          {shape.note && (
            <text x={box.x + box.w / 2} y={box.y + size * 1.75} fontSize={size * 0.5} fill={shape.color} textAnchor="middle" style={{ fontFamily: "Segoe UI, Arial, sans-serif" }}>
              {shape.note}
            </text>
          )}
          {hit && <rect x={box.x} y={box.y} width={box.w} height={box.h} fill="#000" fillOpacity={0} pointerEvents="all" />}
        </g>
      );
    }
    case "text": {
      const [x, y] = pr.toPx(shape.at);
      const size = shape.size * pr.scale;
      const box = shapeBox(shape, pr);
      return (
        <>
          <text x={x} y={y} fontSize={size} fill={shape.color} dominantBaseline="hanging" style={{ fontFamily: "Segoe UI, Arial, sans-serif", whiteSpace: "pre" }}>
            {shape.text.split("\n").map((line, i) => (
              <tspan key={i} x={x} dy={i === 0 ? 0 : size * 1.2}>
                {line || " "}
              </tspan>
            ))}
          </text>
          {hit && <rect x={box.x} y={box.y} width={box.w} height={box.h} fill="#000" fillOpacity={0} pointerEvents="all" />}
        </>
      );
    }
  }
}
