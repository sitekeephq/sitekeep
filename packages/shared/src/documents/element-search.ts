/**
 * Search in IFC properties (#191 B10, docs/features/DOCUMENT_SEARCH.md#ifc-properties):
 * `GET /projects/:pid/search/elements` finds model elements by a property value, in the element
 * indexes of the current versions of the model files the caller can see.
 *
 * Text form (Ctrl+K, MCP): `Pset_DoorCommon.FireRating = EI60` (equals: case, spaces and dashes
 * ignored, numbers by value) or `FireRating ~ EI` / `FireRating: EI` (contains). The property may be
 * the full "Pset.Name" key or the name alone (any set).
 */
export const ELEMENT_SEARCH_OPS = ["=", "contains"] as const;
export type ElementSearchOp = (typeof ELEMENT_SEARCH_OPS)[number];

export interface ElementPropertyQuery {
  /** "Pset_DoorCommon.FireRating" or "FireRating". */
  property: string;
  op: ElementSearchOp;
  value: string;
}

/** Elements listed by default / at most. */
export const ELEMENT_SEARCH_LIMIT = 100;
export const ELEMENT_SEARCH_MAX = 500;

/**
 * Reads "Pset.Property = value", "Property ~ value" or "Property: value"; null when the text is
 * not a property query (no operator, or no letter in the property name).
 */
export function parseElementPropertyQuery(text: string): ElementPropertyQuery | null {
  const m = /^\s*([^=~:]{1,120}?)\s*(=|~|:)\s*(.{1,200}?)\s*$/.exec(text);
  if (!m) return null;
  const property = m[1]!.trim();
  const value = m[3]!.trim().replace(/^["“'](.*)["”']$/, "$1").trim();
  if (!/\p{L}/u.test(property) || /\s{2,}/.test(property) || !value) return null;
  return { property, op: m[2] === "=" ? "=" : "contains", value };
}

/** One element that matched, with its model file. */
export interface ElementPropertyHitDto {
  guid: string;
  name: string | null;
  /** IFC class ("IfcDoor"). */
  cls: string;
  storey: string | null;
  /** The property key that matched ("Pset_DoorCommon.FireRating") and its value. */
  property: string;
  value: string | number | boolean;
  fileId: string;
  fileName: string;
  folderPath: string;
  versionId: string;
  version: number;
}

/** A visible model whose element index cannot be searched now (search never starts indexing). */
export interface ElementSearchSkippedModel {
  fileId: string;
  fileName: string;
  versionId: string;
  /** "pending": not indexed (yet); "old": an index without properties (made before format 2). */
  reason: "pending" | "old";
}

export interface ElementPropertySearchDto {
  query: ElementPropertyQuery;
  results: ElementPropertyHitDto[];
  /** Elements that matched (all models). */
  total: number;
  truncated: boolean;
  /** Models searched. */
  models: number;
  skipped: ElementSearchSkippedModel[];
}
