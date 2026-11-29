import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * Firms (#207 P2), shared by the desktop and the iPhone spec: a company without a short code is flagged in
 * Administration -> Companies and on the project's company list, and the edit form saves name and code at once.
 */
export async function companyEditFlow(page: Page, request: APIRequestContext, phone: boolean) {
  const s = randomUUID().slice(0, 4).toUpperCase();
  const name = `Kodsuz Firma ${s}`;
  const project = (await (await request.post("/api/v1/projects", { data: { code: `FRM-${s}`, name: `Firma ${s}` } })).json()) as { id: string };
  const created = await request.post("/api/v1/companies", { data: { name, projectId: project.id } });
  expect(created.ok(), await created.text()).toBeTruthy();

  await page.goto("/administration");
  await expect(page.getByTestId("company-gaps")).toContainText("kısa kodu yok");
  const row = page.getByTestId(`company-${name}`);
  await expect(row.getByText("Kod yok")).toBeVisible();
  await row.getByRole("button", { name: `${name} firmasını düzenle` }).click();
  const dialog = page.getByRole("dialog", { name: `Firmayı Düzenle: ${name}` });
  await dialog.getByLabel("Firma adı").fill(`${name} AŞ`);
  await dialog.getByLabel("Kısa Kod").fill(`K${s}`);
  await dialog.getByLabel("E-posta").fill(`info-${s.toLowerCase()}@example.com`);
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }
  await dialog.getByRole("button", { name: "Kaydet" }).click();
  await expect(dialog).toBeHidden();
  const saved = page.getByTestId(`company-${name} AŞ`);
  await expect(saved).toContainText(`K${s}`);
  await expect(saved.getByText("Kod yok")).toHaveCount(0);

  // The project's company list: no badge any more for this company.
  await page.goto(`/projects/${project.id}/settings?sekme=uyeler`);
  const section = page.getByTestId("project-companies");
  await expect(section).toContainText(`${name} AŞ`, { timeout: 30_000 });
  await expect(section).toContainText(`K${s}`);
}
