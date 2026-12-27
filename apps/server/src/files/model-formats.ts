/**
 * Model files the viewer opens. IFC is the core's own; a module adds other formats (Connect: Revit .rvt)
 * through `ServerModule.modelFormats`, each with a converter to IFC. The job queue converts such a
 * version to IFC first and then runs the IFC path unchanged (viewer derivative, element index,
 * "Modele sor", version comparison) (docs/features/MODEL_FORMATS.md).
 *
 * The formats come from the modules that are on (app/modules.ts sets the resolver), so a module whose
 * licence lapses stops converting new versions; models converted before stay.
 */
import { registerModelExtension, splitExtension, type ModelNoPreviewReason } from "@sitekeep/shared";

/** What a converter tells about one conversion (kept in the version's ifcSummary.source). */
export interface ModelSourceInfo {
  /** Source format, lower case extension ("rvt"). */
  format: string;
  /** Converter and its version ("rvt-rs 0.25.0"). */
  tool: string;
  /** Release of the authoring software the file was saved with ("2024"); null when unknown. */
  sourceVersion?: string | null;
  /** Elements drawn with an approximate shape (bounding box) instead of their own geometry. */
  approximated?: number;
  /** Placeholder objects without geometry left out of the view (trees, people); they stay in the element list. */
  hidden?: number;
  /** Support level of that release in the converter ("verified", "partial", "experimental"). */
  support?: string | null;
  /** Wall time of the converter in ms (shown on the version, logged). */
  durationMs?: number;
  /** Highest resident memory of the converter in MB; null where it cannot be measured. */
  peakMemoryMb?: number | null;
  /** The model's 3D views in short (Connect 0.15.0, Revit): kept in ifcSummary.source.views. */
  views?: ModelViewsInfo;
  /**
   * A file the converter wrote beside the IFC listing the model's 3D views (rvt-rs `--views-json`, Connect 0.15.0):
   * the core stores it with the model (ifcSummary.source.viewsKey, GET …/versions/:vid/views) and removes this copy.
   */
  viewsFile?: string;
}

/** The 3D views of a converted model in short (Revit: Connect 0.15.0). */
export interface ModelViewsInfo {
  /** Name of the view the model opens with; null when there is none (every element shows). */
  defaultView: string | null;
  /** Where it comes from: the Publish Settings, the Starting View or Revit's default 3D view. */
  defaultSource: "publish" | "starting" | "{3D}" | null;
  /** 3D views listed. */
  count: number;
  /** Of those, in the Publish Settings. */
  published: number;
}

/** One element of a converted model's element index, as a module's `ModelFormat.geometry` reads it. */
export interface IndexedElement {
  /** IFC class in upper case ("IFCWALL"). */
  cls: string;
  /** A property as the index holds it, "Set.Name" ("RvtElementRecordGeometry.BodySource"); booleans may be "T" / "F". */
  prop(key: string): string | number | boolean | null | undefined;
  /** Whether the element has a body in the model; null when the index does not record shapes (older indexes). */
  drawn: boolean | null;
}

/** A model format a module converts to IFC. */
export interface ModelFormat {
  /** Lower case extensions without the dot (["rvt"]). */
  extensions: string[];
  /** Name shown to people ("Revit"). */
  label: string;
  /**
   * Converts `input` to an IFC file at `output`. Throws with a message for people when the file cannot be
   * converted (the version's model status shows it). `timeoutMs` is the job's limit.
   */
  toIfc(input: string, output: string, opts: { timeoutMs: number }): Promise<ModelSourceInfo>;
  /**
   * The converter installed now, in the same form `toIfc` reports as `tool` ("rvt-rs 0.25.0"); null when it is
   * missing. Optional (SDK 0.18.0). When given, the core converts again at start-up the versions whose model came
   * from another converter version, and retries a failed version once per converter version
   * (model-backfill.ts `queueModelReconversion`).
   */
  version?(): Promise<string | null>;
  /**
   * How the converter drew one element, from the properties it writes: "exact", "hidden" (no body), a reason code
   * for an approximate shape ("box", "beam_box", "beam_section", "wall_extent": GEOMETRY_REASONS), or null when the
   * element is not counted. Optional (Connect 0.13.3): without it the viewer marks nothing and no share is shown
   * (model/geometry.ts).
   */
  geometry?(element: IndexedElement): string | null;
}

let resolve: () => readonly ModelFormat[] = () => [];

/** Set once by app/modules.ts: the formats of the modules that are on. Tests set their own. */
export function setModelFormats(fn: () => readonly ModelFormat[]): void {
  resolve = fn;
}

function extensionOf(name: string): string {
  return splitExtension(name).extension.toLowerCase();
}

/** The module format that converts this file to IFC; null for IFC itself and for other files. */
export function modelFormatFor(name: string): ModelFormat | null {
  const ext = extensionOf(name);
  if (!ext || ext === "ifc") return null;
  return resolve().find((f) => f.extensions.includes(ext)) ?? null;
}

/** Extensions the modules that are on convert to IFC (lower case, without the dot). */
export function modelFormatExtensions(): string[] {
  return [...new Set(resolve().flatMap((f) => f.extensions.map((e) => e.toLowerCase())))];
}

/** IFC, or a format a module that is on converts to IFC: the file gets a viewer derivative. */
export function isModelFile(name: string): boolean {
  return extensionOf(name) === "ifc" || modelFormatFor(name) !== null;
}

/**
 * Makes the shared viewer table (viewerFor) open the formats of the modules that are on with the model viewer,
 * on the server (preview info, open links). Called after the modules load.
 */
export function registerModelViewerExtensions(): void {
  for (const f of resolve()) for (const ext of f.extensions) registerModelExtension(ext);
}

/** The installed converter of a format (`ModelFormat.version`); null when the format does not report it or fails to. */
export async function converterVersion(format: ModelFormat | null): Promise<string | null> {
  if (!format?.version) return null;
  try {
    return (await format.version())?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Why the viewer cannot show this model version, null when it can. "format": no viewer for the file's format
 * (not IFC and no module that is on converts it); otherwise the state of the viewer derivative.
 */
export function noPreviewReason(name: string, derivativeStatus: string | null): ModelNoPreviewReason | null {
  if (!isModelFile(name)) return "format";
  if (derivativeStatus === "ready") return null;
  return (derivativeStatus as ModelNoPreviewReason | null) ?? "none";
}
