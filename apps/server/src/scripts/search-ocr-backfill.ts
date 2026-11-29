/**
 * Queues the OCR of existing scanned PDFs for search (#191 B8, docs/features/DOCUMENT_SEARCH.md#ocr):
 *
 *   DATABASE_URL=postgres://… npm run search:ocr-backfill -w @sitekeep/server -- <project code or id> [...]
 *   DATABASE_URL=postgres://… npm run search:ocr-backfill -w @sitekeep/server -- --all
 *
 * Only adds "pdf_ocr_backfill" jobs (one per project); the running server reads the PDFs in its bulk
 * lane, within the per-file limits. Project administrators can do the same from the API
 * (POST /api/v1/projects/:pid/search/ocr).
 */
import { inArray, or } from "drizzle-orm";
import { openDb } from "../db/index.js";
import { projects } from "../db/schema.js";
import { queuePdfOcrBackfill } from "../previews/search-ocr.js";

const databaseUrl = process.env.DATABASE_URL;
const args = process.argv.slice(2);
if (!databaseUrl || !args.length) {
  console.error("Usage: DATABASE_URL=… search-ocr-backfill <project code or id> [...] | --all");
  process.exit(1);
}
const handle = await openDb(databaseUrl);
try {
  const uuids = args.filter((a) => /^[0-9a-f-]{36}$/i.test(a));
  const rows = args.includes("--all")
    ? await handle.db.select({ id: projects.id, code: projects.code }).from(projects)
    : await handle.db
        .select({ id: projects.id, code: projects.code })
        .from(projects)
        .where(or(inArray(projects.code, args), ...(uuids.length ? [inArray(projects.id, uuids)] : [])));
  if (!rows.length) console.error("No project found.");
  for (const p of rows) {
    await queuePdfOcrBackfill(handle.db, null, p.id);
    console.log(`queued: ${p.code} (${p.id})`);
  }
} finally {
  await handle.close();
}
