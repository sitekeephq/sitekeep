/** dxf-viewer's plain-JS sources used by the server-side scene build (scene-worker.ts); typed where used. */
declare module "dxf-viewer/src/parser/DxfParser.js" {
  const DxfParser: unknown;
  export default DxfParser;
}
declare module "dxf-viewer/src/DxfScene.js" {
  export const DxfScene: unknown;
}
declare module "opentype.js" {
  const opentype: unknown;
  export default opentype;
  export const parse: unknown;
}
declare module "dxf-viewer/src/ColorTransform.js" {
  /** Contrast correction of a drawing colour against the background (thumb-worker.ts). */
  export function TransformColor(color: number, clearColor: number, colorCorrection: boolean, blackWhiteInversion: boolean): number;
}
