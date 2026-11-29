import { test, expect } from "../support/fixtures";
import { seedTwoStepReview } from "../support/review-page";

/** Review page on a phone (#207): the panes stack, the PDF shows, a stamp can be placed, no sideways scroll. */
test("review page on a phone", async ({ page, request }) => {
  const { project, review } = await seedTwoStepReview(request);
  await page.goto(`/projects/${project.id}/reviews/${review.id}`);
  const ws = page.getByTestId("review-workspace");
  await ws.getByRole("button", { name: "Yan Yana Göster" }).click();
  const left = page.getByTestId("review-pane-0");
  await expect(left.getByTestId("review-overlay-1")).toBeVisible({ timeout: 30_000 });
  await left.getByRole("button", { name: "Kaşe" }).click();
  await left.getByTestId("review-overlay-1").click({ position: { x: 30, y: 30 } });
  await expect(left.getByTestId("review-markups")).toContainText("Onaylandı");
  await expect(page.getByRole("button", { name: "Önceki Adıma Döndür" })).toBeVisible();
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
