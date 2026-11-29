/** "Tüm bildirimler" on an iPhone: filters stack, rows with their project fit without sideways scrolling. */
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { seedNotifications } from "../support/notifications";

async function assertNoSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

test("iPhone: all notifications with filters and preferences fit the screen", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { projects, titles } = await seedNotifications(request, baseURL!);
  await page.goto(`/notifications?project=${projects[0]!.id}`);
  await expect(page.getByRole("heading", { name: "Tüm bildirimler" })).toBeVisible();
  await expect(page.getByTestId("notifications-list").getByText(titles[0]!)).toBeVisible();
  await expect(page.getByTestId("notification-project").first()).toHaveText(projects[0]!.code);
  await expect(page.getByTestId("notifications-filter-type")).toBeVisible();
  await assertNoSidewaysScroll(page);
  await page.getByTestId("notifications-settings").click();
  await expect(page.getByTestId("email-notifications")).toBeVisible();
  await assertNoSidewaysScroll(page);
});
