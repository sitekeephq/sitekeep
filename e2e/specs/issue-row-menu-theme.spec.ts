/**
 * Fewer clicks and a dark theme (#207 §4, §9): right-click an issue row to change its status (with "Geri al")
 * or delete it; the account menu switches between light and dark, remembered after a reload.
 */
import { expect, runState, test } from "../support/fixtures";

test("issue row menu: status with undo, delete", async ({ page }) => {
  const { project } = await runState();
  const title = `Sağ tık ${Date.now().toString(36)}`;
  const created = await page.request.post(`/api/v1/projects/${project.id}/issues`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  await page.goto(`/projects/${project.id}/issues`);
  const row = page.getByRole("row", { name: new RegExp(title) });
  await row.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Durumu: Devam Ediyor" }).click();
  await expect(row).toContainText("Devam Ediyor");
  await page.locator(".toast").getByRole("button", { name: "Geri al" }).click();
  await expect(row).toContainText("Açık");

  await row.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Sil" }).click();
  await page.getByRole("dialog", { name: "Sorunu Sil" }).getByRole("button", { name: "Sil" }).click();
  await expect(row).toHaveCount(0);
});

test("dark theme from the account menu, remembered", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/files`);
  await page.locator(".topbar-account").click();
  await page.getByTestId("theme-dark").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe("rgb(15, 20, 25)");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator(".topbar-account").click();
  await page.getByTestId("theme-light").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
