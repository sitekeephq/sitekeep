/**
 * Vite plugin: Brotli and gzip copies of the build's text and wasm files (#206 "Load time").
 * The server sends the copy the browser accepts (apps/server/src/app/web-static.ts,
 * @fastify/static preCompressed), so nothing is compressed per request and a reverse proxy
 * without gzip settings still delivers small files. index.html is excluded: the server rewrites it
 * per request (CSP nonce).
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

const COMPRESSIBLE = /\.(?:js|mjs|css|json|svg|wasm|map|txt|xml|webmanifest|bcmap|pfb|ttf)$/i;
/** Below this the copies are not worth a lookup. */
const MIN_BYTES = 1024;

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(full)));
    else out.push(full);
  }
  return out;
}

/** Writes `<file>.br` and `<file>.gz` next to each compressible file of `dir`; returns the byte totals. */
export async function precompressDir(dir: string): Promise<{ files: number; raw: number; br: number; gzip: number }> {
  const totals = { files: 0, raw: 0, br: 0, gzip: 0 };
  const todo = (await files(dir)).filter((f) => COMPRESSIBLE.test(f) && path.relative(dir, f) !== "index.html");
  await Promise.all(
    todo.map(async (file) => {
      if ((await stat(file)).size < MIN_BYTES) return;
      const data = await readFile(file);
      const [b, g] = await Promise.all([
        brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
        gz(data, { level: 9 }),
      ]);
      // A copy that saves nothing is left out; the plain file is sent instead.
      if (b.length < data.length) await writeFile(`${file}.br`, b);
      if (g.length < data.length) await writeFile(`${file}.gz`, g);
      totals.files++;
      totals.raw += data.length;
      totals.br += Math.min(b.length, data.length);
      totals.gzip += Math.min(g.length, data.length);
    }),
  );
  return totals;
}

export function precompress(): Plugin {
  let outDir = "dist";
  return {
    name: "sitekeep-precompress",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const t = await precompressDir(outDir);
      const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
      this.info?.(`precompressed ${t.files} files: ${mb(t.raw)} MB → br ${mb(t.br)} MB, gzip ${mb(t.gzip)} MB`);
    },
  };
}
