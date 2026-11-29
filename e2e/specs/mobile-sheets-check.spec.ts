/** #207 P2 Sheets on the iPhone: the check after reading is usable on a phone. */
import { test, expect } from "../support/fixtures";
import { sheetProject } from "../support/sheet-check";

test("sheets on the iPhone: check and confirm the sheets read", async ({ page }) => {
  test.setTimeout(120_000);
  const { project } = await sheetProject(page, "SCP");
  await page.goto(`/projects/${project.id}/sheets`);
  await page.getByTestId("sheets-pending-open").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("2. sayfanın kısa numarası")).toHaveValue("A-0102");
  await dialog.getByTestId("sheets-check-confirm").click();
  await expect(dialog.getByText("Bekleyen pafta kalmadı.")).toBeVisible();
  await dialog.getByRole("button", { name: "Kapat" }).last().click();
  await expect(page.getByTestId("sheets-grid").getByTestId("sheet-card")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
