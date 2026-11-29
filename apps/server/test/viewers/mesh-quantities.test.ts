/** Volume and area measured from the triangle mesh for elements without base quantities (docs/features/QUANTITIES.md). */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runIfcWorker } from "../../src/jobs/queue.js";
import { MESH_QUANTITIES_FORMAT, type IndexFile } from "../../src/jobs/version-index.js";
import { ModelIndex } from "../../src/model/model-index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let dir: string;
let file: IndexFile;
let mep: IndexFile;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "7dcde-meshq-"));
  const out = path.join(dir, "index.json");
  await runIfcWorker(path.join(here, "../fixtures/mesh-quantities.ifc"), null, 60_000, out);
  file = JSON.parse(readFileSync(out, "utf8")) as IndexFile;
  const mepOut = path.join(dir, "mep.json");
  await runIfcWorker(path.join(here, "../fixtures/mep-quantities.ifc"), null, 60_000, mepOut);
  mep = JSON.parse(readFileSync(mepOut, "utf8")) as IndexFile;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mesh quantities in the element index", () => {
  it("measures elements without quantity sets in m³ and m² (model in mm)", () => {
    expect(file.meshQV).toBe(MESH_QUANTITIES_FORMAT);
    const idx = ModelIndex.of(file);
    expect(idx.hasMeshQuantities).toBe(true);
    const wall = idx.meshQuantities("0MqWall000000000000001")!;
    expect(wall.volume).toBeCloseTo(4.5, 3);
    expect(wall.area).toBeCloseTo(15, 3); // one side face
    const slab = idx.meshQuantities("0MqSlab000000000000001")!;
    expect(slab.volume).toBeCloseTo(4, 3);
    expect(slab.area).toBeCloseTo(20, 3); // plan area
  });

  it("measures the net solid: the opening is cut out, its reveals do not count", () => {
    const wall = ModelIndex.of(file).meshQuantities("0MqWall000000000000002")!;
    expect(wall.volume).toBeCloseTo(3.9, 3);
    expect(wall.area).toBeCloseTo(13, 3);
  });

  it("leaves elements whose sets have a volume or an area as exported", () => {
    const idx = ModelIndex.of(file);
    expect(idx.meshQuantities("0MqWall000000000000003")).toBeNull();
    expect(idx.meshQuantities("0MqColu000000000000001")).toBeNull();
  });

  it("measures every element with a body (also those with quantity sets) with its oriented box", () => {
    const idx = ModelIndex.of(file);
    expect(idx.hasMeasures).toBe(true);
    const wall = idx.measure("0MqWall000000000000003")!;
    expect(wall.volume).toBeCloseTo(4.5, 3);
    expect(wall.obb[0]).toBeCloseTo(5, 3);
    expect(wall.obb[1]).toBeCloseTo(3, 3);
    expect(wall.obb[2]).toBeCloseTo(0.3, 3);
    expect(wall.length).toBeCloseTo(3, 3); // the extrusion depth (the wall's height)
    expect(wall.lengthFrom).toBe("sweep");
  });

  it("reads as absent from an older index", () => {
    const { meshQ: _q, meshQV: _v, measure: _m, ...older } = file;
    const idx = ModelIndex.of(older as IndexFile);
    expect(idx.hasMeshQuantities).toBe(false);
    expect(idx.meshQuantities("0MqWall000000000000001")).toBeNull();
    expect(idx.measure("0MqWall000000000000001")).toBeNull();
    // Format 1 (before #206): rebuilt once by the Metraj page.
    expect(ModelIndex.of({ ...file, meshQV: 1 }).hasMeshQuantities).toBe(false);
  });
});

/** #206: pipes, ducts and cable trays had no length and volumes like 216 m³ for one tray. */
describe("linear MEP elements (fixtures/mep-quantities.ifc, millimetres)", () => {
  const m = (guid: string) => ModelIndex.of(mep).measure(guid)!;

  it("measures a pipe: extrusion depth as its length, the mesh volume of the round section", () => {
    const pipe = m("0MepPipeA000000000001");
    expect(pipe.length).toBeCloseTo(6, 6);
    expect(pipe.lengthFrom).toBe("sweep");
    expect(pipe.volume).toBeCloseTo(Math.PI * 0.05 ** 2 * 6, 3); // 0.0471 m³ (48 segments per circle)
    expect(pipe.obb[0]).toBeCloseTo(6, 3);
    expect(pipe.obb[1]).toBeCloseTo(0.1, 2);
  });

  it("keeps a diagonal hollow pipe's own length and wall volume (no axis-aligned box)", () => {
    const pipe = m("0MepPipeB000000000001");
    expect(pipe.length).toBeCloseTo(6, 6);
    expect(pipe.obb[0]).toBeCloseTo(6, 3);
    expect(pipe.volume).toBeCloseTo(Math.PI * (0.05 ** 2 - 0.045 ** 2) * 6, 3);
  });

  it("measures a U-shaped cable tray as its sheet metal, not its box", () => {
    const tray = m("0MepTray0000000000001");
    expect(tray.length).toBeCloseTo(6, 6);
    expect(tray.volume).toBeCloseTo(0.005952, 5);
    expect(tray.obb).toEqual([6, 0.3, 0.1]);
  });

  it("takes a swept disk's directrix, a mapped duct's depth and a beam's Axis representation", () => {
    expect(m("0MepPipeC000000000001").length).toBeCloseTo(9, 6);
    expect(m("0MepPipeC000000000001").volume).toBeCloseTo(Math.PI * 0.05 ** 2 * 9, 2);
    expect(m("0MepDuct0000000000001").length).toBeCloseTo(3, 6);
    expect(m("0MepDuct0000000000001").volume).toBeCloseTo((0.4 * 0.2 - 0.398 * 0.198) * 3, 4);
    const beam = m("0MepBeam0000000000001");
    expect([beam.length, beam.lengthFrom]).toEqual([4, "axis"]);
    expect(beam.volume).toBeCloseTo(0.32, 4);
  });

  it("leaves the length to the oriented box when the geometry has no sweep or axis", () => {
    const tray = m("0MepTray0000000000003");
    expect(tray.length).toBeNull();
    expect(tray.obb[0]).toBeCloseTo(6, 3);
    expect(tray.volume).toBeCloseTo(0.18, 3);
  });

  it("measures elements with an exported volume too (the inventory checks it against the box)", () => {
    expect(ModelIndex.of(mep).meshQuantities("0MepTray0000000000002")).toBeNull();
    expect(m("0MepTray0000000000002").volume).toBeCloseTo(0.005952, 5);
  });
});
