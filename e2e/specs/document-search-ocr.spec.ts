/**
 * OCR of scanned PDFs for search (issue #191 B8, docs/features/DOCUMENT_SEARCH.md#ocr): a PDF whose
 * second page is a scan is read by OCR in the background; the panel finds a word of the scan with
 * its page and the "OCR" badge.
 */
import path from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { test, expect, runState } from "../support/fixtures";

/** A text page, then a page that is only an image of `scan` (no text layer). */
async function scannedPdf(scan: string): Promise<Buffer> {
  GlobalFonts.registerFromPath(path.resolve(__dirname, "../../apps/server/assets/fonts/LiberationSans-Regular.ttf"), "E2ESearchScan");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([420, 200]).drawText("Kapak sayfasi", { x: 40, y: 120, size: 18, font });
  const scale = 200 / 72;
  const canvas = createCanvas(Math.round(420 * scale), Math.round(200 * scale));
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#000000";
  g.font = `${22 * scale}px E2ESearchScan`;
  g.fillText(scan, 30 * scale, 100 * scale);
  const image = await doc.embedPng(canvas.toBuffer("image/png"));
  doc.addPage([420, 200]).drawImage(image, { x: 0, y: 0, width: 420, height: 200 });
  return Buffer.from(await doc.save());
}

test("finds the words of a scanned page by OCR, with the page and the OCR badge", async ({ page, diagnostics }) => {
  void diagnostics;
  // OCR waits behind the other background work of the upload (text, title block check) in the bulk lane.
  test.setTimeout(150_000);
  const { project } = await runState();
  const api = page.request;
  // A word OCR reads reliably: letters only, upper case.
  const word = `TARAMA${Date.now().toString(36).replace(/\d/g, "").toUpperCase().slice(0, 4)}`;
  const name = `e2e-ocr-${Date.now()}.pdf`;
  const res = await api.post(`/api/v1/projects/${project.id}/folders/${project.rootFolderId}/files`, {
    multipart: { file: { name, mimeType: "application/pdf", buffer: await scannedPdf(`KOLON ${word}`) } },
  });
  expect(res.ok(), await res.text()).toBe(true);
  // Text, then OCR, run in the background.
  await expect
    .poll(
      async () => {
        const r = (await (await api.get(`/api/v1/projects/${project.id}/search?q=${word}`)).json()) as { results: { name: string; ocr?: boolean }[] };
        return r.results.map((h) => `${h.name}:${h.ocr === true}`);
      },
      { timeout: 90_000 },
    )
    .toEqual([`${name}:true`]);

  await page.goto(`/projects/${project.id}/files`);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("radio", { name: "Tüm Klasörler" }).check();
  await panel.getByRole("searchbox", { name: "Arama metni" }).fill(word);
  await panel.getByRole("button", { name: "Ara", exact: true }).click();
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  const hit = results.getByTestId("search-hit");
  await expect(hit).toContainText(name);
  await expect(hit.getByTestId("snippet-page")).toHaveText("s. 2");
  await expect(hit.getByTestId("snippet-ocr")).toHaveText("OCR");
});
