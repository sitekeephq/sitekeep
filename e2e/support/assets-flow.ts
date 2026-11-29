import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, runState } from "./fixtures";

/** Varlıklar (#207 P3), shared by the desktop and the iPhone spec: create, find, edit, export, delete. */
export async function assetsFlow(page: Page, phone: boolean) {
  const { project } = await runState();
  const code = `VRL-${randomUUID().slice(0, 4).toUpperCase()}`;
  await page.goto(`/projects/${project.id}/assets`);
  const pageEl = page.getByTestId("assets-page");
  await expect(pageEl.getByRole("heading", { name: "Varlıklar" })).toBeVisible();
  await pageEl.getByRole("button", { name: "+ Yeni Varlık" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Yeni Varlık" });
  await dialog.getByLabel("Kod").fill(code);
  await dialog.getByLabel("Ad", { exact: true }).fill("Yangın pompası");
  await dialog.getByLabel("Kategori").fill("Mekanik");
  await dialog.getByLabel("Durum").selectOption("installed");
  await dialog.getByLabel("Garanti bitişi").fill("2028-10-01");
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }
  await dialog.getByRole("button", { name: "Kaydet" }).click();
  await expect(dialog).toHaveCount(0);
  const row = page.getByTestId(`asset-${code}`);
  await expect(row).toContainText("Yangın pompası");
  await expect(row).toContainText("Monte Edildi");
  await expect(row).toContainText("01.10.2028");

  await pageEl.getByRole("searchbox", { name: /Kod, ad/ }).fill(code);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `${code} varlığını aç` }).click();
  const edit = page.getByRole("dialog", { name: `Varlık: ${code}` });
  await edit.getByLabel("Durum").selectOption("in_service");
  await edit.getByRole("button", { name: "Kaydet" }).click();
  await expect(row).toContainText("Kullanımda");

  const csv = await page.request.get(`/api/v1/projects/${project.id}/assets.csv`);
  expect(csv.ok()).toBe(true);
  expect(await csv.text()).toContain(code);

  await row.getByRole("button", { name: `${code} varlığını sil` }).click();
  await page.getByRole("dialog", { name: "Varlığı Sil" }).getByRole("button", { name: "Sil" }).click();
  await expect(row).toHaveCount(0);
}
