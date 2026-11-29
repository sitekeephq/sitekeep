/**
 * #207 P2 Sheets: the check after reading (numbers and names confirmed before the sheets are listed),
 * the short number on the cards, the bulk PDF merge and the comparison of two sets. Own project,
 * because the check is a project setting.
 */
import { PDFDocument } from "pdf-lib";
import { test, expect } from "../support/fixtures";
import { sheetProject } from "../support/sheet-check";

test("sheets: check after reading, short numbers, PDF merge and set comparison", async ({ page }) => {
  test.setTimeout(150_000);
  const { project, api } = await sheetProject(page, "SCM");
  await page.goto(`/projects/${project.id}/sheets`);
  await expect(page.getByTestId("sheets-pending")).toContainText("2 paftanın kontrolü bekleniyor");
  await expect(page.getByTestId("sheet-card")).toHaveCount(0);

  await page.getByTestId("sheets-pending-open").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("1. sayfanın pafta numarası")).toHaveValue("PRJ-ABC-ZZ-01-DR-A-0101");
  await expect(dialog.getByLabel("1. sayfanın kısa numarası")).toHaveValue("A-0101");
  await dialog.getByLabel("2. sayfanın pafta adı").fill("BIRINCI KAT");
  await dialog.getByTestId("sheets-check-confirm").click();
  await expect(dialog.getByText("Bekleyen pafta kalmadı.")).toBeVisible();
  await dialog.getByRole("button", { name: "Kapat" }).last().click();
  await expect(page.getByTestId("sheets-pending")).toHaveCount(0);

  const cards = page.getByTestId("sheets-grid").getByTestId("sheet-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator(".sheet-number")).toHaveText("A-0101");
  await expect(cards.nth(1)).toContainText("BIRINCI KAT");

  // Merge both sheets into one PDF.
  await page.locator(".sheets-count input[type=checkbox]").check();
  await page.getByTestId("sheets-merge").getByRole("button", { name: "PDF Birleştir" }).click();
  const download = page.getByTestId("sheets-merge-download");
  await expect(download).toBeVisible({ timeout: 60_000 });
  await expect(download).toContainText("2 sayfa");
  const pdf = await page.request.get((await download.getAttribute("href"))!);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect((await PDFDocument.load(await pdf.body())).getPageCount()).toBe(2);

  // Two sets: an issue with one sheet, then a set with both; the comparison shows the added sheet.
  const sheets = ((await (await page.request.get(`${api}/sheets`)).json()) as { sheets: { id: string }[] }).sheets;
  const a = ((await (await page.request.post(`${api}/sheet-sets`, { data: { name: "İhale", sheetIds: [sheets[0]!.id] } })).json()) as { id: string }).id;
  expect((await page.request.post(`${api}/sheet-sets/${a}/publish`, { data: {} })).ok()).toBe(true);
  await page.request.post(`${api}/sheet-sets`, { data: { name: "Uygulama", sheetIds: sheets.map((s) => s.id) } });
  await page.reload();
  await page.getByTestId("sheets-compare-open").click();
  const cmp = page.getByRole("dialog");
  await cmp.getByTestId("sheets-compare-a").selectOption({ label: "İhale · Yayın 01" });
  await cmp.getByTestId("sheets-compare-b").selectOption({ label: "Uygulama (şu an)" });
  await cmp.getByTestId("sheets-compare-run").click();
  const result = cmp.getByTestId("sheets-compare-result");
  await expect(result).toContainText("Eklendi: 1");
  await expect(result.locator("tr[data-change=added]")).toContainText("PRJ-ABC-ZZ-01-DR-A-0102");
});
