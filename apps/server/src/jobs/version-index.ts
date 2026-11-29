/** IFC element indexes (GlobalId → class, name, propsHash, details) used for version comparison and "Modele sor". */
import { createReadStream } from "node:fs";
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { versionIndexes } from "../db/schema.js";
import type { Storage } from "../core/platform/storage.js";

/** GlobalId → [IFC class, Name, propsHash] */
export type ElementIndex = Record<string, [string, string | null, string]>;

export async function saveVersionIndex(
  db: Db,
  storage: Storage,
  versionId: string,
  projectId: string,
  file: string,
  elementCount: number,
): Promise<void> {
  const stored = await storage.put(createReadStream(file), `projects/${projectId}/indexes`);
  const [old] = await db.select().from(versionIndexes).where(eq(versionIndexes.versionId, versionId));
  await db
    .insert(versionIndexes)
    .values({ versionId, storageKey: stored.key, elementCount })
    .onConflictDoUpdate({
      target: versionIndexes.versionId,
      set: { storageKey: stored.key, elementCount, createdAt: new Date() },
    });
  if (old && old.storageKey !== stored.key) await storage.remove(old.storageKey);
  cache.delete(versionId);
}

/** Parsed index file. Format 1 has only `elements`; format 2 adds storeys, types, materials and properties. */
export interface IndexFile {
  v: number;
  elements: ElementIndex;
  storeys?: { name: string; elevation: number | null }[];
  keys?: string[];
  vals?: (string | number | boolean)[];
  /**
   * GlobalId → [expressId, storey index (-1), type name (vals index, -1), material (vals index, -1), placement hash,
   * [key, val, key, val …], keys whose value comes from the type (newer indexes), type GlobalId (vals index, -1; newer indexes)]
   */
  details?: Record<string, [number, number, number, number, string, number[], number[]?, number?]>;
  /** Metres, m² and m³ per model unit (IfcUnitAssignment); absent in older indexes. */
  units?: { length: number; area: number; volume: number };
  /** Version of the `openings` field (OPENINGS_FORMAT); absent in older indexes. */
  openingsV?: number;
  /**
   * Host GlobalId → openings voiding it: [opening GlobalId, filling door/window GlobalId, extruded
   * solids [profile area m², profile width m, profile height m, extrusion height m]] (no solids: unmeasured).
   */
  openings?: Record<string, [string, string | null, [number, number, number, number][]][]>;
  /** Version of the `geom` field (GEOMETRY_FORMAT); absent in older indexes. */
  geomV?: number;
  /** GlobalId → fingerprint of the element's shape representation (version comparison, FP-1). */
  geom?: Record<string, string>;
  /** Version of the `meshQ` field (MESH_QUANTITIES_FORMAT); absent in older indexes. */
  meshQV?: number;
  /**
   * GlobalId → [volume m³ (null: open mesh), one-side area m²] measured from the triangle mesh, for
   * elements whose quantity sets have neither a volume nor an area.
   */
  meshQ?: Record<string, [number | null, number | null]>;
  /**
   * GlobalId → geometry measures of every element with a body (format 2 of `meshQ`): [volume m³ (null:
   * open mesh or larger than its box), one-side area m², oriented bounding box sides m (longest first) ×3,
   * axis length m from the IFC geometry, its source ("sweep": extrusion depth / sweep directrix, "axis":
   * the Axis representation)].
   */
  measure?: Record<string, [number | null, number | null, number, number, number, number | null, "sweep" | "axis" | null]>;
}

/** Index format that "Modele sor" and property-level comparison need. */
export const MODEL_INDEX_FORMAT = 2;

/** Openings format the quantity inventory needs (jobs/ifc-worker.ts writes the same number). */
export const OPENINGS_FORMAT = 1;

/** Shape fingerprint format the version comparison needs (jobs/ifc-worker.ts writes the same number). */
export const GEOMETRY_FORMAT = 1;

/**
 * Quantities measured from the mesh, for the quantity inventory (jobs/ifc-worker.ts writes the same
 * number). 2: winding repaired and volumes bounded by the oriented box; `measure` for every element.
 * An index with a lower number is rebuilt once when the Metraj page opens it (ensureOpeningsIndex).
 */
export const MESH_QUANTITIES_FORMAT = 2;

const cache = new Map<string, IndexFile>();
const CACHE_SIZE = 8;

/** Reads an index from storage (a few recent ones stay in memory). */
export async function loadIndexFile(storage: Storage, versionId: string, storageKey: string): Promise<IndexFile> {
  const hit = cache.get(versionId);
  if (hit) {
    cache.delete(versionId);
    cache.set(versionId, hit);
    return hit;
  }
  const chunks: Buffer[] = [];
  for await (const c of storage.get(storageKey)) chunks.push(c as Buffer);
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as IndexFile;
  cache.set(versionId, parsed);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return parsed;
}

/** Only the GlobalId → [class, name, hash] part (version comparison). */
export async function loadVersionIndex(storage: Storage, versionId: string, storageKey: string): Promise<ElementIndex> {
  return (await loadIndexFile(storage, versionId, storageKey)).elements;
}
