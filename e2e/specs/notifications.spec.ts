/**
 * "Tüm bildirimler" (#207 P2, #189): each notification shows its project, the list filters by
 * project, state and type, "mark these read" stays inside the filter, a row opens its record, the
 * e-mail preferences open on the page, and the texts follow the reader's language (#206).
 */
import { test, expect } from "../support/fixtures";
import { seedNotifications } from "../support/notifications";

test("all notifications: project badge, filters, mark read within the filter, preferences, open the record", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { projects, titles } = await seedNotifications(request, baseURL!);
  const [a, b] = projects;

  // The same row in both languages (stored as key + parameters).
  const inLang = async (lang: string) =>
    ((await (await request.get(`/api/v1/notifications?project=${a!.id}`, { headers: { "x-sitekeep-language": lang } })).json()) as { title: string }[])[0]!.title;
  expect(await inLang("tr")).toContain("size atandı");
  expect(await inLang("en")).toContain("has been assigned to you");

  await page.goto(`/notifications?project=${a!.id}`);
  await expect(page.getByRole("heading", { name: "Tüm bildirimler" })).toBeVisible();
  const list = page.getByTestId("notifications-list");
  await expect(list.getByTestId("notification-item")).toHaveCount(1);
  await expect(list.getByTestId("notification-project")).toHaveText(a!.code);
  await expect(list.getByText(titles[0]!)).toBeVisible();
  await expect(list.getByText(/\d{2}\.\d{2}\.\d{4}/)).toBeVisible();

  // Mark read inside the filter: project B stays unread.
  await page.getByTestId("notifications-filter-state").selectOption("unread");
  await expect(list.getByTestId("notification-item")).toHaveCount(1);
  await page.getByTestId("notifications-read-all").click();
  await expect(page.getByTestId("notifications-empty")).toContainText("Bu süzgeçlere uyan bildirim yok.");
  await page.getByTestId("notifications-filter-project").selectOption(b!.id);
  await expect(list.getByText(titles[1]!)).toBeVisible();
  await expect(list.locator(".bell-item.unread")).toHaveCount(1);

  // A type with nothing in it: empty state with its next step.
  await page.getByTestId("notifications-filter-type").selectOption("overdue");
  await expect(page.getByTestId("notifications-empty")).toBeVisible();
  await page.getByRole("button", { name: "Süzgeçleri temizle" }).click();
  await expect(page).toHaveURL(/\/notifications$/);

  // Preferences on the page.
  await page.getByTestId("notifications-settings").click();
  await expect(page.getByTestId("email-notifications")).toBeVisible();

  // A row opens its record.
  await page.goto(`/notifications?project=${b!.id}`);
  await page.getByTestId("notifications-list").getByText(titles[1]!).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${b!.id}/`));

  // The bell shows the project too.
  await page.locator(".bell .topbar-icon").click();
  await expect(page.locator(".bell-menu").getByTestId("notification-project").first()).toBeVisible();
});
