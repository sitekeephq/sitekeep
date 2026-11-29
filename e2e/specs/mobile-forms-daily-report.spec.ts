/** Daily report on an iPhone (#207): the labour table with the company column and "Sorun aç" fit the screen. */
import { test, expect } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedDailyReport } from "../support/daily-report";

needsModules("field");

test("iPhone: daily report with company column fits the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, form, companyName } = await seedDailyReport(request);
  await page.goto(`/projects/${project.id}/forms/${form.id}`);
  const personel = page.locator(".form-item", { hasText: "Personel" }).filter({ has: page.locator("table") }).first();
  await personel.getByRole("button", { name: "+ Satır" }).click();
  await personel.getByLabel("Firma").selectOption({ label: companyName });
  await expect(page.locator(".form-item", { hasText: "Gelen Malzemeler" }).first().getByRole("button", { name: "Sorun aç" })).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
});
