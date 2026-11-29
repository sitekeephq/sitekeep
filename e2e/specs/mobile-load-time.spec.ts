import { test, expect, runState } from "../support/fixtures";

/** Load time (#206) on a phone: a direct URL shows the skeleton, then the page, without sideways scroll. */
test("a direct project URL opens on a phone", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`, { waitUntil: "commit" });
  await expect(page.locator(".boot, .sk-page, .app .main").first()).toBeVisible();
  await expect(page.locator(".app .main h1").first()).toBeVisible();
  await expect(page.locator(".app .main .sk-page")).toHaveCount(0);
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
