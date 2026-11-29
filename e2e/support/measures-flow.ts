import type { Page } from "@playwright/test";
import { expect, runState } from "./fixtures";
import { uploadServerIfc } from "./seed-files";

/** Volume measurement (#207 P3): selecting an element shows its measures under the properties. */
export async function measuresFlow(page: Page, phone: boolean) {
  const { project } = await runState();
  const ifc = await uploadServerIfc(page.request, project.id, project.rootFolderId, "sample-wall.ifc", `e2e-measure-${Date.now().toString(36)}.ifc`);
  await page.goto(`/projects/${project.id}/viewer?v=${ifc.versionId}`);
  await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 90_000 });
  const canvas = page.locator(".viewer-container canvas").first();
  // The wall stands left of the centre on a narrow screen.
  const box = (await canvas.boundingBox())!;
  const at = phone ? { x: box.width * 0.3, y: box.height * 0.55 } : { x: box.width / 2, y: box.height / 2 };
  if (phone) await canvas.tap({ position: at });
  else await canvas.click({ position: at });
  const measures = page.getByTestId("element-measures");
  // On a phone the properties open under the model, the measures first.
  await expect(measures).toBeVisible({ timeout: 30_000 });
  await expect(measures.getByRole("heading", { name: "Ölçüler" })).toBeInViewport();
  // The index may still be building on a fresh model; then the panel says so, else it shows the numbers.
  await expect(measures).toContainText(/Hacim|hazırlanıyor/, { timeout: 30_000 });
  if (phone) {
    // No sideways scroll; clearing the selection folds the panel and gives the model the screen back.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.getByRole("button", { name: /Seçimi (kaldır|temizle)/ }).click();
    await expect(measures).toHaveCount(0);
    await expect(page.locator(".panel.right")).toBeHidden();
  }
}
