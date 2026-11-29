/**
 * Serving the built web app (#206 "Load time"): hashed /assets/* are cached for a year, other files
 * are revalidated, index.html is never cached, and the build's Brotli / gzip copies are sent when the
 * browser accepts them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { IMMUTABLE, REVALIDATE, webAssetCacheControl } from "../../src/app/web-static.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

let dir: string;
let handle: DbHandle;
let app: FastifyInstance;
const JS = "export const x = " + JSON.stringify("a".repeat(4000)) + ";\n";

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-web-static-"));
  const web = path.join(dir, "web");
  mkdirSync(path.join(web, "assets"), { recursive: true });
  mkdirSync(path.join(web, "brand"), { recursive: true });
  writeFileSync(path.join(web, "index.html"), `<!doctype html><html><head><script type="module" src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>`);
  writeFileSync(path.join(web, "assets", "index-abc.js"), JS);
  writeFileSync(path.join(web, "assets", "index-abc.js.br"), brotliCompressSync(JS));
  writeFileSync(path.join(web, "assets", "index-abc.js.gz"), gzipSync(JS));
  writeFileSync(path.join(web, "assets", "small-def.js"), "export {};\n");
  writeFileSync(path.join(web, "brand", "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), webDist: web });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("web build serving", () => {
  it("caches hashed assets for a year and sends the Brotli copy", async () => {
    const res = await app.inject({ method: "GET", url: "/assets/index-abc.js", headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe(IMMUTABLE);
    expect(res.headers["content-encoding"]).toBe("br");
    expect(String(res.headers["content-type"])).toMatch(/javascript/);
    expect(String(res.headers.vary)).toMatch(/accept-encoding/i);
    expect(Number(res.headers["content-length"] ?? res.rawPayload.length)).toBeLessThan(JS.length / 5);
  });

  it("falls back to gzip, then to the plain file", async () => {
    const gz = await app.inject({ method: "GET", url: "/assets/index-abc.js", headers: { "accept-encoding": "gzip" } });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    const plain = await app.inject({ method: "GET", url: "/assets/index-abc.js", headers: { "accept-encoding": "identity" } });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body).toBe(JS);
    // A small file without compressed copies is sent as it is.
    const small = await app.inject({ method: "GET", url: "/assets/small-def.js", headers: { "accept-encoding": "br" } });
    expect(small.statusCode).toBe(200);
    expect(small.headers["content-encoding"]).toBeUndefined();
    expect(small.headers["cache-control"]).toBe(IMMUTABLE);
  });

  it("revalidates files without a hash and never caches index.html", async () => {
    const logo = await app.inject({ method: "GET", url: "/brand/logo.svg" });
    expect(logo.statusCode).toBe(200);
    expect(logo.headers["cache-control"]).toBe(REVALIDATE);
    const index = await app.inject({ method: "GET", url: "/projects/x/files" });
    expect(index.headers["cache-control"]).toBe("no-cache");
    expect(index.body).toContain('<div id="root">');
  });

  it("does not expose the compressed copies as their own URLs", async () => {
    const res = await app.inject({ method: "GET", url: "/assets/index-abc.js.br" });
    // The single-page fallback answers unknown paths with index.html.
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toContain('<div id="root">');
  });

  it("classifies paths", () => {
    expect(webAssetCacheControl("/w", "/w/assets/a-1.js")).toBe(IMMUTABLE);
    expect(webAssetCacheControl("/w", "/w/assets/a-1.js.br")).toBe(IMMUTABLE);
    expect(webAssetCacheControl("/w", "/w/pdfjs/cmaps/x.bcmap")).toBe(REVALIDATE);
    expect(webAssetCacheControl("/w", "/w/assets.js")).toBe(REVALIDATE);
  });
});
