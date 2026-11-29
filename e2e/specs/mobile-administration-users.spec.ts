/** Administration users on an iPhone (#207): search, filters and the CSV dialog fit the screen. */
import { test, expect } from "../support/fixtures";

test("iPhone: administration users toolbar and CSV dialog fit the screen", async ({ page }) => {
  await page.goto("/administration");
  await expect(page.getByLabel("Ad veya e-posta ara")).toBeVisible();
  const wide = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(await wide()).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "CSV içe aktar" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
