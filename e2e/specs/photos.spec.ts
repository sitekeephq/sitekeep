/** Fotoğraflar (#207): gallery of issue photos and image files, filters, lightbox, tags. */
import { test, expect } from "../support/fixtures";
import { seedPhotos } from "../support/photos";

test("photos: gallery, source filter, lightbox and tags", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project, issue, code } = await seedPhotos(request);
  await page.goto(`/projects/${project.id}/photos`);
  await expect(page.getByRole("heading", { name: "Fotoğraflar" })).toBeVisible();
  const tiles = page.getByTestId("photo-tile");
  await expect(tiles).toHaveCount(2);
  await page.getByLabel("Kaynak").selectOption("issue");
  await expect(page).toHaveURL(/source=issue/);
  await expect(tiles).toHaveCount(1);
  await tiles.first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("photo-large")).toBeVisible();
  await dialog.getByLabel("Etiketler").fill("beton, kalıp");
  await dialog.getByTestId("photo-tags-save").click();
  await expect(dialog.getByText("Etiketler kaydedildi.")).toBeVisible();
  await dialog.getByRole("link", { name: "Kaydı aç" }).click();
  await expect(page).toHaveURL(new RegExp(`/issues/${issue.id}`));
  await page.goto(`/projects/${project.id}/photos?tag=beton`);
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText(`Çatlak ${code}`);
  await page.goto(`/projects/${project.id}/photos?from=2000-01-01&to=2000-01-31`);
  await expect(page.getByTestId("photos-empty")).toContainText("Bu süzgeçlere uyan fotoğraf yok.");
});
