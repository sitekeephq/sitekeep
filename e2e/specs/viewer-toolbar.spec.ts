/**
 * #206/#207 viewers: one URL for every document (/open/:versionId; the old /view/… redirects), the
 * shared bar with the version selector and full screen, PDF page thumbnails and Ctrl+F, and
 * markups with an issue pin on a DXF drawing.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { test, expect, runState } from "../support/fixtures";
import { E2E_FIXTURES, uploadProjectFile } from "../support/seed-files";

async function twoPages(word: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([600, 400]).drawText("ZEMIN KAT", { x: 50, y: 300, size: 24, font });
  doc.addPage([600, 400]).drawText(`AKS ${word} DETAYI`, { x: 50, y: 300, size: 24, font });
  return Buffer.from(await doc.save());
}

test("PDF viewer: old URL redirects, version selector, thumbnails, Ctrl+F and full screen", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const name = `e2e-bul-${Date.now().toString(36)}.pdf`;
  await uploadProjectFile(request, project.id, project.rootFolderId, name, await twoPages("KOLONLAR"), "application/pdf");
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, name, await twoPages("KIRISLER"), "application/pdf");
  const file = (await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()) as { latest: { id: string }; versions: { id: string; version: number }[] };
  const v1 = file.versions.find((v) => v.version === 1)!.id;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/view/${file.latest.id}?page=1`);
  await expect(page).toHaveURL(new RegExp(`/open/${file.latest.id}\\?.*as=pdf`));
  await expect(page.getByTestId("pdf-thumbnails").locator(".pdf-thumb")).toHaveCount(2, { timeout: 30_000 });

  // Ctrl+F finds the word on page 2 and goes there.
  await page.locator(".pdf-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+f");
  const find = page.getByTestId("pdf-find");
  await find.getByRole("searchbox").fill("kirisler");
  await expect(page.getByTestId("pdf-find-count")).toHaveText("1 / 1");
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId("pdf-hits").locator("rect")).toHaveCount(1);

  // A thumbnail opens its page.
  await page.getByTestId("pdf-thumbnails").locator('[data-page="1"]').click();
  await expect(page).toHaveURL(/page=1/);

  // The version selector of the shared bar opens V1 in the same viewer.
  await page.getByTestId("viewer-version").selectOption(v1);
  await expect(page).toHaveURL(new RegExp(`/open/${v1}`));
  await expect(page.getByTestId("viewer-fullscreen")).toBeVisible();
});

test("DXF viewer: markups and an issue pin through the shared markup store", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const name = `e2e-isaret-${Date.now().toString(36)}.dxf`;
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, name, await readFile(path.join(E2E_FIXTURES, "tiny.dxf")), "image/vnd.dxf");
  const vid = ((await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/open/${vid}`);
  await expect(page.getByTestId("viewer-bar")).toBeVisible();
  const rect = page.getByTestId("cad-markup-rect");
  await expect(rect).toBeEnabled({ timeout: 60_000 });
  await rect.click();
  const layer = page.getByTestId("cad-markup-layer");
  const box = (await layer.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => ((await (await request.get(`/api/v1/projects/${project.id}/versions/${vid}/markups`)).json()) as unknown[]).length)
    .toBe(1);
  await expect(page.getByTestId("cad-markups")).toContainText("Taslak");

  // A pin opens the issue dialog at once.
  await page.getByTestId("cad-markup-pin").click();
  await layer.click({ position: { x: box.width / 2 + 120, y: box.height / 2 } });
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const list = async () => (await (await request.get(`/api/v1/projects/${project.id}/versions/${vid}/markups`)).json()) as { page: number; shapes: { type: string; stamp?: string }[] }[];
  expect((await list()).map((m) => m.shapes[0]!.type).sort()).toEqual(["pin", "rect"]);

  // The PDF viewer's highlighter and stamps (#241) on the drawing too.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByTestId("cad-markup-highlight").click();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2 + 90);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 95, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await list()).length).toBe(3);
  await page.getByTestId("cad-markup-stamp").click();
  await page.getByTestId("cad-stamp-kind").selectOption("rejected");
  await layer.click({ position: { x: box.width / 2 - 200, y: box.height / 2 - 120 } });
  await expect.poll(async () => (await list()).length).toBe(4);
  const all = await list();
  expect(all.map((m) => m.shapes[0]!.type).sort()).toEqual(["highlight", "pin", "rect", "stamp"]);
  expect(all.find((m) => m.shapes[0]!.type === "stamp")!.shapes[0]!.stamp).toBe("rejected");
  expect(all.every((m) => m.page === 1)).toBe(true);
  await expect(page.getByTestId("cad-markups")).toContainText("Reddedildi");
});
