/** PDF markups, issue links and IFC version comparison (Sprint B / E). */
import type { IssuePriority, IssueStatus } from "../core/types.js";

/** A point in PDF user space (points, origin bottom-left), so markups do not depend on zoom. */
export type PdfPoint = [number, number];

interface ShapeBase {
  /** CSS colour, e.g. "#d92d20". */
  color: string;
  /** Stroke width in PDF points. */
  width: number;
}

export type MarkupShape =
  | (ShapeBase & { type: "pen"; points: PdfPoint[] })
  | (ShapeBase & { type: "rect"; from: PdfPoint; to: PdfPoint })
  | (ShapeBase & { type: "cloud"; from: PdfPoint; to: PdfPoint })
  | (ShapeBase & { type: "arrow"; from: PdfPoint; to: PdfPoint })
  | (ShapeBase & { type: "text"; at: PdfPoint; text: string; size: number })
  /** A pin at a point: where an issue sits on the sheet. */
  | (ShapeBase & { type: "pin"; at: PdfPoint })
  /** Highlighter: a wide, see-through freehand stroke. */
  | (ShapeBase & { type: "highlight"; points: PdfPoint[] })
  /** Polyline (open) or polygon (`closed`), drawn point by point. */
  | (ShapeBase & { type: "polyline"; points: PdfPoint[]; closed?: boolean })
  /** A stamp: a framed word ("Onaylandı" …) with who stamped it and when. */
  | (ShapeBase & { type: "stamp"; at: PdfPoint; stamp: MarkupStamp; note: string; size: number })
  /** Measurement: two points = distance, more = path length, `area` = closed polygon area. */
  | (ShapeBase & { type: "measure"; points: PdfPoint[]; area?: boolean })
  /**
   * Page scale (calibration). Two points and their real length, or a drawing scale 1:`ratio`
   * without points. The newest scale markup on a page sets the scale of its measurements.
   */
  | (ShapeBase & { type: "scale"; metresPerUnit: number; from?: PdfPoint; to?: PdfPoint; ratio?: number });

export type MarkupShapeType = MarkupShape["type"];

export const MARKUP_STAMPS = ["approved", "approved_with_comments", "revise", "rejected", "reviewed", "for_information", "void"] as const;
export type MarkupStamp = (typeof MARKUP_STAMPS)[number];

/** Metres in one PDF point on paper (1/72 inch). */
export const METRES_PER_PDF_POINT = 0.0254 / 72;

/** Metres per PDF point for a drawing scale 1:`ratio` (paper size as printed). */
export function metresPerUnitForRatio(ratio: number): number {
  return METRES_PER_PDF_POINT * ratio;
}

/** Metres per PDF point from a calibration line of `realMetres`. Null for a zero-length line. */
export function metresPerUnitFromLine(from: PdfPoint, to: PdfPoint, realMetres: number): number | null {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
  return d > 0 && realMetres > 0 ? realMetres / d : null;
}

/** Scale of a page: the newest scale shape among the given markups (ordered oldest first). */
export function pageScale(markups: readonly { shapes: readonly MarkupShape[] }[]): Extract<MarkupShape, { type: "scale" }> | null {
  let found: Extract<MarkupShape, { type: "scale" }> | null = null;
  for (const m of markups) for (const s of m.shapes) if (s.type === "scale") found = s;
  return found;
}

/**
 * Value of a measurement: metres (length) or square metres (area) with a scale; without one, the
 * size on paper in millimetres (length) or square millimetres (area).
 */
export function measureValue(
  shape: Extract<MarkupShape, { type: "measure" }>,
  metresPerUnit: number | null,
): { value: number; unit: "m" | "m2" | "mm" | "mm2" } {
  const pts = shape.points;
  if (shape.area) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      s += a[0] * b[1] - b[0] * a[1];
    }
    const units2 = Math.abs(s) / 2;
    return metresPerUnit ? { value: units2 * metresPerUnit ** 2, unit: "m2" } : { value: units2 * (METRES_PER_PDF_POINT * 1000) ** 2, unit: "mm2" };
  }
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return metresPerUnit ? { value: len * metresPerUnit, unit: "m" } : { value: len * METRES_PER_PDF_POINT * 1000, unit: "mm" };
}

export interface MarkupDto {
  id: string;
  versionId: string;
  /** 1-based page number. */
  page: number;
  shapes: MarkupShape[];
  authorId: string;
  authorName?: string;
  /** Drafts are visible only to their author (like Forma). */
  published: boolean;
  /** Made inside a review (#207): seen only there until released to the file's markups. */
  reviewId?: string | null;
  /** When a review markup was released to the file's general markups (explicit, audited). */
  releasedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type IssueLinkKind = "markup" | "version" | "clash_group";

export interface IssueLinkDto {
  id: string;
  issueId: string;
  kind: IssueLinkKind;
  targetId: string;
  createdAt: string;
  /** Summary of the linked issue (lists on the PDF page). */
  issue?: { number: number; title: string; status: IssueStatus; priority: IssuePriority };
  /** Where the target lives (issue page). */
  target?: { fileId: string; fileName: string; versionId: string; version: number; page?: number; clashTestId?: string; title?: string };
}

/** A form item an issue was opened from (issue page; Field module). */
export interface IssueFormLinkDto {
  formId: string;
  /** Form number ("GSR-0003"). */
  number: string;
  /** Template name. */
  name: string;
  status: string;
  itemLabel: string;
  /** Table row (0-based) the issue is about, or null. */
  row: number | null;
  /** The form's page. */
  link: string;
}

/** File version with the caller's rights, for viewer pages that start from a version id. */
export interface VersionInfoDto {
  id: string;
  fileId: string;
  fileName: string;
  folderId: string;
  version: number;
  currentVersion: number;
  extension: string;
  size: number;
  uploadedAt: string;
  canDownload: boolean;
  canMarkup: boolean;
}

export interface CompareClassCount {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}

export interface VersionCompareDto {
  from: { versionId: string; fileName: string; version: number; elementCount: number };
  to: { versionId: string; fileName: string; version: number; elementCount: number };
  /** IFC GlobalIds. */
  added: string[];
  removed: string[];
  changed: string[];
  unchanged: number;
  byClass: Record<string, CompareClassCount>;
  /** Class and name of every added, removed or changed element: GlobalId → [class, name]. */
  elements: Record<string, [string, string | null]>;
  /** Both indexes carry properties and storeys (new index format); otherwise only the lists above. */
  detailed?: boolean;
  /** An old-format index is being upgraded in the background; ask again for the detailed result. */
  upgrading?: boolean;
  /** Storey of every added / removed / changed element (detailed only). */
  storeys?: Record<string, string | null>;
  /** Property-level changes of changed elements: GlobalId → [{prop, from, to}] (detailed only). */
  changes?: Record<string, import("../coordination/model-query.js").ComparePropChange[]>;
  /** Changes grouped by kind, storey, class (and property), most significant first (detailed only). */
  groups?: import("../coordination/model-query.js").CompareGroupDto[];
}
