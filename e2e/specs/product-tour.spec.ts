import { test, expect, runState } from "../support/fixtures";
import { expectCardBesideHighlight, productTour, startProductTourFromMenu, walkProductTour } from "../support/product-tour-flow";

test("product tour walks every step: folders to the model, the loaded viewer, modules, page tours (#289)", async ({ page }) => {
  test.setTimeout(240_000);
  await walkProductTour(page);
});

test("?tur=1 on Bugün starts at once, Esc closes (#289 T2, T9)", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/today?tur=1`);
  const tour = page.getByRole("dialog", { name: "Ürün Turu" });
  await expect(tour).toBeVisible();
  await expect(tour.getByRole("heading", { name: "Bugün" })).toBeVisible();
  await expect(tour.getByTestId("product-tour-navigate-note")).toHaveCount(0);
  await tour.getByRole("button", { name: "İleri" }).click();
  await expect(tour.getByRole("heading", { name: "Günlük Özet" })).toBeVisible();
  await expectCardBesideHighlight(page, "today grid");
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  // The ?tur=1 is removed, so a reload does not start the tour again.
  await expect(page).not.toHaveURL(/tur=1/);
});

test("started on another page, the tour says where it goes before it moves (#289 T2, T4)", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  await expect(page.locator(".project-outlet h1")).toBeVisible();
  await startProductTourFromMenu(page);
  const tour = productTour(page);
  await expect(tour.getByTestId("product-tour-navigate-note")).toContainText("Bugün");
  await page.waitForTimeout(400);
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/issues`));
  await expectCardBesideHighlight(page, "menu entry");
  await tour.getByRole("button", { name: "İleri" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/today`));
  await expect(tour.getByTestId("product-tour-navigate-note")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
});
