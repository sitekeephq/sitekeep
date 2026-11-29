/** Review list on an iPhone: search, "Bana Atanan" and the filter bar fit without sideways scrolling. */
import { test, expect, runState } from "../support/fixtures";
import { seedReviewList } from "../support/review-list";

test("iPhone: review list filters fit the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await runState();
  const seeded = await seedReviewList(request, project.id, project.rootFolderId);
  await page.goto(`/projects/${project.id}/reviews?bana=1`);
  await expect(page.getByText(seeded.mine).first()).toBeVisible();
  await expect(page.getByText(seeded.other)).toHaveCount(0);
  await expect(page.getByTestId("reviews-mine")).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
});
