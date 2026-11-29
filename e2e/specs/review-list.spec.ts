/** Review list (#207 P2): search, "Bana Atanan", filters in the address, chips and the empty state. */
import { test, expect, runState } from "../support/fixtures";
import { seedReviewList } from "../support/review-list";

test("review list: search, assigned to me and filters", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await runState();
  const seeded = await seedReviewList(request, project.id, project.rootFolderId);

  await page.goto(`/projects/${project.id}/reviews`);
  await expect(page.getByRole("heading", { name: "İncelemeler" })).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: seeded.mine })).toBeVisible();
  await expect(rows.filter({ hasText: seeded.other })).toBeVisible();

  // "Bana Atanan": only the review whose step is the admin's.
  await page.getByTestId("reviews-mine").click();
  await expect(page).toHaveURL(/bana=1/);
  await expect(rows.filter({ hasText: seeded.mine })).toBeVisible();
  await expect(rows.filter({ hasText: seeded.other })).toHaveCount(0);
  await page.getByRole("button", { name: "Tümü", exact: true }).click();
  // Both filters write the address: let "Tümü" land before the search writes it again.
  await expect(page).not.toHaveURL(/bana=1/);

  // Search (Turkish case folding) and a template filter from the address.
  await page.getByPlaceholder("No, ad, şablon, adım ara…").fill("zemin raporu");
  await expect(rows.filter({ hasText: seeded.other })).toBeVisible();
  await expect(rows.filter({ hasText: seeded.mine })).toHaveCount(0);
  await page.goto(`/projects/${project.id}/reviews?sablon=${encodeURIComponent(seeded.otherTemplate)}`);
  await expect(rows.filter({ hasText: seeded.other })).toBeVisible();
  await expect(rows.filter({ hasText: seeded.mine })).toHaveCount(0);

  // Overdue: none of them; the empty state says the filters hide them.
  await page.goto(`/projects/${project.id}/reviews?termin=overdue&q=${encodeURIComponent(seeded.mine)}`);
  await expect(page.getByText("Filtrelere uyan inceleme yok.").first()).toBeVisible();

  // The API applies the same filters.
  const api = (await (await request.get(`/api/v1/projects/${project.id}/reviews?mine=1&q=${encodeURIComponent(seeded.mine)}`)).json()) as { name: string }[];
  expect(api.map((r) => r.name)).toEqual([seeded.mine]);
});
