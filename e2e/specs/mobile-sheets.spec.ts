/**
 * Sheets on the iPhone (docs/features/SHEETS.md): the cards show the thumbnails the server made of
 * the PDF pages, and the page does not scroll sideways.
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { test, expect, runState } from "../support/fixtures";

async function drawingSet(numbers: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const no of numbers) {
    const page = doc.addPage([1190, 842]);
    page.drawText("KAT PLANI", { x: 80, y: 780, size: 18, font });
    page.drawText(`PAFTA NO: ${no}`, { x: 1040, y: 140, size: 7, font });
  }
  return Buffer.from(await doc.save());
}

test("sheets on the iPhone: server thumbnails on the cards, no sideways scroll", async ({ page }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = `M${Date.now().toString(36).toUpperCase()}`;
  const folder = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Paftalar ${run}` } });
  const folderId = ((await folder.json()) as { id: string }).id;
  expect((await page.request.patch(`${api}/folders/${folderId}`, { data: { state: "shared" } })).ok()).toBe(true);
  const up = await page.request.post(`${api}/folders/${folderId}/files`, {
    multipart: { file: { name: `Set ${run}.pdf`, mimeType: "application/pdf", buffer: await drawingSet([`${run}-A-101`, `${run}-A-102`]) } },
  });
  expect(up.ok(), await up.text()).toBe(true);
  await expect
    .poll(
      async () => {
        const list = (await (await page.request.get(`${api}/sheets?q=${run}`)).json()) as { sheets: { thumbnail: boolean }[] };
        return list.sheets.length === 2 && list.sheets.every((s) => s.thumbnail);
      },
      { timeout: 60_000 },
    )
    .toBe(true);

  await page.goto(`/projects/${project.id}/sheets`);
  await page.getByLabel("Numara, ad ya da dosya ara").fill(run);
  const cards = page.getByTestId("sheets-grid").getByTestId("sheet-card");
  await expect(cards).toHaveCount(2);
  const thumb = cards.first().locator('img[data-source="server"]');
  await expect(thumb).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
