/** Meeting attendance and minutes publishing on an iPhone: fits the screen. */
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { manageHasMinutesPublishing, seedMeeting } from "../support/meeting-minutes";

needsModules("manage");

test("iPhone: attendance selects and the publish button fit the screen", async ({ page, request }) => {
  test.skip(!manageHasMinutesPublishing(), "Manage 0.7.0+");
  test.setTimeout(90_000);
  const { project } = await runState();
  const m = await seedMeeting(request, project.id);
  await page.goto(`/projects/${project.id}/works/${m.id}`);
  await expect(page.getByTestId("meeting-attendance")).toHaveCount(2);
  await expect(page.getByTestId("minutes-publish")).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
});
