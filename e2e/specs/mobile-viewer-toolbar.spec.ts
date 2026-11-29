/** #207 P3 on the iPhone: the PDF viewer's search and page thumbnails, no sideways scroll. */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { test, expect, runState } from "../support/fixtures";
import { uploadProjectFile } from "../support/seed-files";

test("PDF viewer on the iPhone: search and page thumbnails", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([600, 400]).drawText("KAPAK", { x: 50, y: 300, size: 24, font });
  doc.addPage([600, 400]).drawText("DOSEME PLANI", { x: 50, y: 300, size: 24, font });
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, `tel-${Date.now().toString(36)}.pdf`, Buffer.from(await doc.save()), "application/pdf");
  const vid = ((await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;
  await page.goto(`/projects/${project.id}/open/${vid}`);
  await page.getByRole("button", { name: /Ara/ }).click();
  await page.getByTestId("pdf-find").getByRole("searchbox").fill("doseme");
  await expect(page.getByTestId("pdf-find-count")).toHaveText("1 / 1");
  await expect(page).toHaveURL(/page=2/);
  await page.getByTestId("pdf-thumbs-toggle").click();
  await expect(page.getByTestId("pdf-thumbnails").locator(".pdf-thumb")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
