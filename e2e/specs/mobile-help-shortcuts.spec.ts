/** Help on the phone (#207 §8): from the account menu, full width, no sideways scroll, closes. */
import { expect, runState, test } from "../support/fixtures";

test("iPhone help panel from the account menu fits the screen", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/files`);
  await page.locator(".topbar-account").click();
  await page.getByRole("menuitem", { name: "Bu sayfa için yardım" }).click();
  const panel = page.getByTestId("help-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Dokümanlar" })).toBeVisible();
  const box = (await panel.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await panel.getByRole("button", { name: "Yardımı kapat" }).click();
  await expect(panel).toHaveCount(0);
});
