/**
 * Daily report (#207, Field 0.10.0): labour rows by company, an issue opened from any item and linked
 * both ways, form photos in Fotoğraflar, and the weather setting (off until the Privacy Centre allows it).
 */
import { test, expect } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedDailyReport } from "../support/daily-report";

needsModules("field");

test("daily report: company column, issue from an item both ways, photo in the gallery, weather setting", async ({ page, request }) => {
  test.setTimeout(120_000);
  const { project, form, companyName } = await seedDailyReport(request);

  // Labour by company: the Firma column offers the project's companies.
  await page.goto(`/projects/${project.id}/forms/${form.id}`);
  const personel = page.locator(".form-item", { hasText: "Personel" }).filter({ has: page.locator("table") }).first();
  await personel.getByRole("button", { name: "+ Satır" }).click();
  await personel.getByLabel("Firma").selectOption({ label: companyName });
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByText("Kaydedildi").first()).toBeVisible();
  await page.reload();
  await expect(personel.getByLabel("Firma")).toHaveValue(/[0-9a-f-]{36}/);
  await expect(personel.getByLabel("Firma").locator("option:checked")).toHaveText(companyName);

  // Any item opens an issue; the issue page links back to the form.
  const malzeme = page.locator(".form-item", { hasText: "Gelen Malzemeler" }).first();
  await malzeme.getByRole("button", { name: "Sorun aç" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Oluştur" }).click();
  const badge = malzeme.getByRole("link", { name: /Sorun #\d+/ });
  await expect(badge).toBeVisible();
  await badge.click();
  const linked = page.getByTestId("issue-forms");
  await expect(linked).toContainText("Bağlı Formlar");
  await expect(linked).toContainText("Madde: Gelen Malzemeler");
  await linked.getByRole("link", { name: new RegExp(form.number) }).click();
  await expect(page).toHaveURL(new RegExp(`/forms/${form.id}`));

  // The form photo is in Fotoğraflar.
  await page.goto(`/projects/${project.id}/photos?source=form`);
  await expect(page.getByTestId("photo-tile")).toHaveCount(1);
  await expect(page.getByTestId("photo-tile").first()).toContainText("Günlük Şantiye Raporu");

  // Weather: the project setting says the connection is off in the Privacy Centre.
  await page.goto(`/projects/${project.id}/forms`);
  await page.getByRole("button", { name: "Şablonlar" }).click();
  const weather = page.getByTestId("weather-settings");
  await weather.locator("summary").click();
  await expect(weather).toContainText("Gizlilik Merkezi'nde kapalı");
  await expect(weather.getByLabel("Sağlayıcı")).toBeVisible();
});
