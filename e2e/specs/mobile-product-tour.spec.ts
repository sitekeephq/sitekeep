import { test, expect, runState } from "../support/fixtures";
import { walkProductTour } from "../support/product-tour-flow";

test("phone tour opens the hamburger for menu steps and keeps the card off the highlight", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/today?tur=1`);
  const tour = page.getByRole("dialog", { name: "Ürün Turu" });
  await expect(tour).toBeVisible();
  await expect(tour).toHaveClass(/tour-card-phone/);
  await expect(tour.getByRole("heading", { name: "Bugün" })).toBeVisible();
  await expect(page.locator(".sidenav.menu-open")).toBeVisible();
  await expect(page.getByRole("link", { name: "Bugün" })).toBeVisible();
  await tour.getByRole("button", { name: "İleri" }).click();
  await expect(tour.getByRole("heading", { name: "Günlük Özet" })).toBeVisible();
  await expect(page.locator(".sidenav.menu-open")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
});

test("iPhone product tour walks every step from the account menu (#289)", async ({ page }) => {
  test.setTimeout(240_000);
  await walkProductTour(page);
});
