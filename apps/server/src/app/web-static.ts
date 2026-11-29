/**
 * How the built web app (WEB_DIST) is served (#206 "Load time").
 *
 * - Files under /assets/ carry a content hash in their name (Vite), so a browser may keep them for a
 *   year without asking again ("immutable"). A new release has new names; index.html (no-cache,
 *   build-app.ts) points at them.
 * - Everything else (brand images, pdf.js data, the fragments worker, manifest) has a stable name:
 *   the browser revalidates it (ETag / Last-Modified → 304).
 * - The build writes Brotli and gzip copies next to the large files (apps/web/vite.config.ts,
 *   precompress); the one the browser accepts is sent, else the plain file. Nothing is compressed
 *   per request.
 */
import path from "node:path";
import type { FastifyReply } from "fastify";

export const IMMUTABLE = "public, max-age=31536000, immutable";
export const REVALIDATE = "public, no-cache";

/** Cache-Control of a static file of the web build, by its path on disk. */
export function webAssetCacheControl(root: string, file: string): string {
  const rel = path.relative(root, file).split(path.sep);
  return rel.length > 1 && rel[0] === "assets" ? IMMUTABLE : REVALIDATE;
}

/** Options for @fastify/static serving the web build. */
export function webStaticOptions(root: string, serveIndexSeparately: boolean) {
  return {
    root,
    wildcard: false,
    preCompressed: true,
    // fastify-static's own max-age would apply to every file; the header is set per file below.
    cacheControl: false,
    setHeaders: (reply: FastifyReply, file: string) => {
      reply.header("cache-control", webAssetCacheControl(root, file));
    },
    // The compressed copies are picked through preCompressed, not addressed directly.
    globIgnore: ["**/*.br", "**/*.gz", ...(serveIndexSeparately ? ["index.html"] : [])],
    ...(serveIndexSeparately && { index: false as const }),
  };
}
