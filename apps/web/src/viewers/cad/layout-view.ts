/**
 * Wipeouts and paper-space layouts in the CAD viewer (#216). The server rewrote the DXF
 * (@sitekeep/shared dxf-normalize.ts): wipeouts are solid fills in the marker colour
 * WIPEOUT_COLOR, every layout is one block insert on its own layer (SK$LAYOUT$n) and its
 * viewports are listed in the preview's meta. Here, on top of dxf-viewer without forking it:
 *
 * - wipeout fills are painted in the background colour (also after the background changes) and
 *   drawn after the layers they cover (`wipeoutBelow`) and before everything else;
 * - a layout is shown by drawing the scene once per viewport, the model transformed by the
 *   viewport's scale, twist and centre and clipped to its rectangle (scissor test), then the
 *   layout's own entities (title block, notes, tables) on top.
 *
 * The math is pure and unit-tested (apps/web/test/viewers/cad-layout.test.ts).
 */
import { isLayoutLayer, WIPEOUT_COLOR, type CadLayout, type CadViewport } from "@sitekeep/shared";
import type { DxfViewer } from "dxf-viewer";
import * as THREE from "three";

/** 2D affine map x' = a x + c y + e, y' = b x + d y + f. */
export type Affine = [a: number, b: number, c: number, d: number, e: number, f: number];

export const applyAffine = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/**
 * Model scene coordinates → layout scene coordinates for one viewport. Scene coordinates are
 * drawing coordinates minus the scene origin; the layout's paper origin sits at `anchor`.
 * paper = centre + s·R(twist)·(model − viewCentre), s = paper height / model view height.
 */
export function viewportAffine(vp: CadViewport, anchor: [number, number], origin: { x: number; y: number }): Affine {
  const s = vp.height / vp.viewHeight;
  const t = (vp.twist * Math.PI) / 180;
  const a = s * Math.cos(t);
  const b = s * Math.sin(t);
  // q_s = sR·p_s + sR·(O − vc) + anchor + c − O
  const ox = origin.x - vp.viewCenter[0];
  const oy = origin.y - vp.viewCenter[1];
  return [a, b, -b, a, a * ox - b * oy + anchor[0] + vp.center[0] - origin.x, b * ox + a * oy + anchor[1] + vp.center[1] - origin.y];
}

/** A viewport's rectangle in scene coordinates. */
export function viewportRect(vp: CadViewport, anchor: [number, number], origin: { x: number; y: number }) {
  const cx = anchor[0] + vp.center[0] - origin.x;
  const cy = anchor[1] + vp.center[1] - origin.y;
  return { minX: cx - vp.width / 2, maxX: cx + vp.width / 2, minY: cy - vp.height / 2, maxY: cy + vp.height / 2 };
}

/** The layout's sheet in scene coordinates (for "fit"). */
export function layoutBounds(l: CadLayout, origin: { x: number; y: number }) {
  if (!l.extents) return null;
  const dx = l.anchor[0] - origin.x;
  const dy = l.anchor[1] - origin.y;
  return { minX: l.extents.minX + dx, maxX: l.extents.maxX + dx, minY: l.extents.minY + dy, maxY: l.extents.maxY + dy };
}

/** Scissor rectangle (CSS pixels, origin bottom left) of a scene rectangle for an orthographic camera; null when off screen. */
export function scissorRect(
  r: { minX: number; maxX: number; minY: number; maxY: number },
  cam: { left: number; right: number; top: number; bottom: number; zoom: number; position: { x: number; y: number } },
  size: { width: number; height: number },
): [number, number, number, number] | null {
  const halfW = (cam.right - cam.left) / 2 / cam.zoom;
  const halfH = (cam.top - cam.bottom) / 2 / cam.zoom;
  const cx = cam.position.x + (cam.left + cam.right) / 2 / cam.zoom;
  const cy = cam.position.y + (cam.top + cam.bottom) / 2 / cam.zoom;
  const px = (x: number) => ((x - (cx - halfW)) / (2 * halfW)) * size.width;
  const py = (y: number) => ((y - (cy - halfH)) / (2 * halfH)) * size.height;
  const x0 = Math.max(0, Math.floor(px(r.minX)));
  const x1 = Math.min(size.width, Math.ceil(px(r.maxX)));
  const y0 = Math.max(0, Math.floor(py(r.minY)));
  const y1 = Math.min(size.height, Math.ceil(py(r.maxY)));
  return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
}

interface ObjLike {
  material?: unknown;
  _dxfViewerLayer?: { name: string } | null;
}
const layerName = (o: ObjLike) => o._dxfViewerLayer?.name ?? "0";
const isWipeout = (o: ObjLike) => !!(o.material as { userData?: { skWipeout?: boolean } } | undefined)?.userData?.skWipeout;

/** Draw order: layers under the wipeouts, the wipeouts, then everything else (order kept within each part). */
export function orderWipeouts<T extends ObjLike>(objects: T[], below: Iterable<string>): T[] {
  const under = new Set(below);
  const w: T[] = [];
  const first: T[] = [];
  const rest: T[] = [];
  for (const o of objects) (isWipeout(o) ? w : under.has(layerName(o)) ? first : rest).push(o);
  return w.length ? [...first, ...w, ...rest] : objects;
}

type Internals = {
  clearColor: number;
  _TransformColor(c: number): number;
  _GetSimpleColorMaterial(c: number, instanceType?: number): THREE.Material;
  Render(): void;
};

/** Before Load: wipeout fills get the background colour (now and whenever it changes) and are marked. */
export function patchWipeouts(v: DxfViewer): void {
  const x = v as unknown as Internals;
  const transform = x._TransformColor.bind(v);
  x._TransformColor = (c: number) => (c === WIPEOUT_COLOR ? x.clearColor : transform(c));
  const material = x._GetSimpleColorMaterial.bind(v);
  x._GetSimpleColorMaterial = (c: number, instanceType?: number) => {
    const m = material(c, instanceType);
    if (c === WIPEOUT_COLOR) m.userData.skWipeout = true;
    return m;
  };
}

/** After Load: wipeouts in their draw order. */
export function applyWipeoutOrder(v: DxfViewer, below: string[]): void {
  const scene = v.GetScene();
  scene.children = orderWipeouts(scene.children as (THREE.Object3D & ObjLike)[], below);
}

/**
 * Shows one layout (or the model when `layout` is null) by taking over dxf-viewer's Render().
 * Returns a function that restores the model view.
 */
export function showLayout(v: DxfViewer, layout: CadLayout): () => void {
  const x = v as unknown as Internals;
  const plain = x.Render.bind(v);
  const renderer = v.GetRenderer();
  if (!renderer) return () => undefined;
  const scene = v.GetScene();
  const origin = v.GetOrigin();
  const vps = layout.viewports.map((vp) => ({ m: viewportAffine(vp, layout.anchor, origin), rect: viewportRect(vp, layout.anchor, origin) }));
  const size = new THREE.Vector2();
  x.Render = () => {
    const cam = v.GetCamera();
    const kids = scene.children as (THREE.Object3D & ObjLike)[];
    const shown = kids.map((o) => o.visible);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setScissorTest(false);
    renderer.clear();
    renderer.getSize(size);
    scene.matrixAutoUpdate = false;
    try {
      // The model through each viewport (the user's layer choices apply), clipped to its frame.
      kids.forEach((o, i) => (o.visible = shown[i]! && !isLayoutLayer(layerName(o))));
      for (const { m, rect } of vps) {
        const box = scissorRect(rect, cam, { width: size.x, height: size.y });
        if (!box) continue;
        scene.matrix.set(m[0], m[2], 0, m[4], m[1], m[3], 0, m[5], 0, 0, 1, 0, 0, 0, 0, 1);
        scene.matrixWorldNeedsUpdate = true;
        renderer.setScissorTest(true);
        renderer.setScissor(box[0], box[1], box[2], box[3]);
        renderer.render(scene, cam);
      }
      renderer.setScissorTest(false);
      scene.matrix.identity();
      scene.matrixWorldNeedsUpdate = true;
      // The sheet itself on top.
      kids.forEach((o) => (o.visible = layerName(o) === layout.layer));
      renderer.render(scene, cam);
    } finally {
      kids.forEach((o, i) => (o.visible = shown[i]!));
      scene.matrix.identity();
      scene.matrixWorldNeedsUpdate = true;
      renderer.autoClear = autoClear;
    }
  };
  const b = layoutBounds(layout, origin);
  if (b) v.FitView(b.minX, b.maxX, b.minY, b.maxY);
  x.Render();
  return () => {
    x.Render = plain;
    plain();
  };
}
