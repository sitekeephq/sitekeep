/**
 * File thumbnails of models and drawings (docs/features/VIEWERS.md#file-thumbnails): the server draws a small
 * picture of an IFC model after its conversion and of a DXF drawing after its 2D scene; the share dialog's
 * cards and the file drawer show it instead of the file type tag.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, runState } from "../support/fixtures";
import { E2E_FIXTURES as fixtures, uploadProjectFile, uploadServerIfc } from "../support/seed-files";

test("models and drawings get a picture in the share dialog and the file drawer", async ({ page }) => {
  test.setTimeout(180_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Resim ${run}` } })).json()) as { id: string }).id;
  const model = await uploadServerIfc(page.request, project.id, folder, "coord-arch.ifc", `mimari-${run}.ifc`);
  const dxfName = `kat-${run}.dxf`;
  const { fileId: dxfId } = await uploadProjectFile(page.request, project.id, folder, dxfName, readFileSync(path.join(fixtures, "tiny.dxf")), "application/dxf");
  const dxfVersion = ((await (await page.request.get(`${api}/files/${dxfId}`)).json()) as { latest: { id: string } }).latest.id;

  // The pictures are made in the job queue after the conversion / the 2D scene.
  for (const vid of [model.versionId, dxfVersion]) {
    await expect
      .poll(async () => (await page.request.get(`${api}/versions/${vid}/thumbnail`)).status(), { timeout: 90_000, intervals: [500, 1_000, 2_000] })
      .toBe(200);
  }
  const res = await page.request.get(`${api}/versions/${model.versionId}/thumbnail`);
  expect(res.headers()["content-type"]).toBe("image/webp");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${folder}`);
  for (const name of [model.name, dxfName]) {
    const row = page.getByRole("row").filter({ hasText: name });
    await expect(row).toBeVisible();
    await row.getByRole("checkbox").check();
  }
  await page.getByTestId("bulk-share").click();
  await page.getByTestId("share-tab-external").click();
  const strip = page.getByTestId("share-preview");
  await expect(strip.getByTestId("share-preview-card")).toHaveCount(2);
  for (const name of [model.name, dxfName]) {
    const card = strip.locator(`[data-testid="share-preview-card"][title="${name}"]`);
    await expect(card).toHaveAttribute("data-state", "image", { timeout: 30_000 });
    await expect(card.locator("img")).toBeVisible();
    // A real picture, not a broken image.
    expect(await card.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(480);
  }
  await page.keyboard.press("Escape");

  // The file drawer shows the model's picture.
  await page.goto(`/projects/${project.id}/files/${folder}?file=${model.fileId}`);
  const drawer = page.locator("aside.drawer");
  await expect(drawer.getByRole("heading", { name: model.name })).toBeVisible();
  await expect(drawer.getByTestId("file-thumbnail").locator("img")).toBeVisible({ timeout: 30_000 });
});
