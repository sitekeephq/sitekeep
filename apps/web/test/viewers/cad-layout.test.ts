import { describe, expect, it } from "vitest";
import type { CadLayout, CadViewport } from "@sitekeep/shared";
import { applyAffine, layoutBounds, orderWipeouts, scissorRect, viewportAffine, viewportRect } from "../../src/viewers/cad/layout-view";

const vp: CadViewport = { center: [150, 150], width: 250, height: 200, viewCenter: [1000, 300], viewHeight: 4000, twist: 0 };
const origin = { x: 900, y: 250 };
const anchor: [number, number] = [900, 250];

describe("layout viewports", () => {
  it("maps the model view centre to the viewport centre at the viewport scale", () => {
    const m = viewportAffine(vp, anchor, origin);
    // Model point 1000,300 (scene 100,50) lands on paper 150,150 (scene anchor + 150,150 - origin).
    expect(applyAffine(m, 1000 - origin.x, 300 - origin.y)).toEqual([150, 150]);
    // 4000 model units over 200 mm of paper: 1/20.
    const [x] = applyAffine(m, 1000 + 2000 - origin.x, 300 - origin.y);
    expect(x).toBeCloseTo(250);
  });

  it("rotates the model by the view twist about the view centre", () => {
    const m = viewportAffine({ ...vp, twist: 90 }, anchor, origin);
    const [x, y] = applyAffine(m, 1000 + 2000 - origin.x, 300 - origin.y);
    expect(x).toBeCloseTo(150);
    expect(y).toBeCloseTo(250);
  });

  it("clips to the viewport rectangle on screen", () => {
    expect(viewportRect(vp, anchor, origin)).toEqual({ minX: 25, maxX: 275, minY: 50, maxY: 250 });
    const cam = { left: -500, right: 500, top: 250, bottom: -250, zoom: 1, position: { x: 0, y: 0 } };
    // 1000 × 500 scene units on a 1000 × 500 pixel canvas: pixels = units + offset.
    expect(scissorRect({ minX: 25, maxX: 275, minY: 50, maxY: 250 }, cam, { width: 1000, height: 500 })).toEqual([525, 300, 250, 200]);
    expect(scissorRect({ minX: 600, maxX: 700, minY: 0, maxY: 10 }, cam, { width: 1000, height: 500 })).toBeNull();
  });

  it("fits the sheet by its extents", () => {
    const l: CadLayout = { name: "A1", tab: 1, layer: "SK$LAYOUT$1", anchor, extents: { minX: 0, minY: 0, maxX: 841, maxY: 594 }, viewports: [vp] };
    expect(layoutBounds(l, { x: 0, y: 0 })).toEqual({ minX: 900, maxX: 1741, minY: 250, maxY: 844 });
    expect(layoutBounds({ ...l, extents: null }, origin)).toBeNull();
  });
});

describe("wipeout draw order", () => {
  const obj = (layer: string, wipeout = false) => ({ name: `${layer}${wipeout ? "*" : ""}`, _dxfViewerLayer: { name: layer }, material: { userData: wipeout ? { skWipeout: true } : {} } });
  it("draws the covered layers, then the masks, then the rest", () => {
    const objects = [obj("A-TEXT"), obj("S-CONC"), obj("POZ", true), obj("POZ"), obj("S-REBAR"), obj("S-CONC")];
    expect(orderWipeouts(objects, ["S-CONC", "S-REBAR"]).map((o) => o.name)).toEqual(["S-CONC", "S-REBAR", "S-CONC", "POZ*", "A-TEXT", "POZ"]);
  });
  it("leaves drawings without wipeouts alone", () => {
    const objects = [obj("B"), obj("A")];
    expect(orderWipeouts(objects, ["A"])).toBe(objects);
  });
});
