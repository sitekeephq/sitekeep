/** Fotoğraflar on an iPhone: grid and filters fit the screen; the lightbox opens. */
import { test, expect } from "../support/fixtures";
import { seedPhotos } from "../support/photos";

test("iPhone: photo gallery fits the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await seedPhotos(request);
  await page.goto(`/projects/${project.id}/photos`);
  await expect(page.getByTestId("photo-tile")).toHaveCount(2);
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  await page.getByTestId("photo-tile").first().click();
  await expect(page.getByTestId("photo-large")).toBeVisible();
});
