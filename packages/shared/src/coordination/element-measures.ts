/** POST /projects/:pid/versions/:vid/measures (#207 P3): measures of model elements from the quantity index. */
export interface ElementMeasuresDto {
  versionId: string;
  /** The version's index has geometry measures (older indexes are rebuilt when the Metraj page opens them). */
  measured: boolean;
  elements: {
    guid: string;
    /** m³ from the closed mesh; null when open, larger than its box, or not measured. */
    volume: number | null;
    /** One-side area, m². */
    area: number | null;
    /** Axis length (extrusion / sweep / Axis), m. */
    length: number | null;
    /** Oriented bounding box, m, longest first. */
    box: [number, number, number] | null;
  }[];
  total: { volume: number; area: number; length: number; measured: number };
}
