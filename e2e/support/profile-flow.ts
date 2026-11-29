import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Hesabım → profile card (#207 P3), shared by the desktop and the iPhone spec. */
export async function profileFlow(page: Page, phone: boolean) {
  const me = (await (await page.request.get("/api/v1/me/profile")).json()) as { name: string; email: string; projects: unknown[] };
  await page.goto("/account");
  const card = page.getByTestId("profile-card");
  await expect(card.getByRole("heading", { name: me.name })).toBeVisible();
  await expect(card).toContainText(me.email);
  await expect(card).toContainText(`Projelerim (${me.projects.length})`);
  const title = phone ? "Saha Mühendisi" : "Proje Müdürü";
  await card.getByRole("button", { name: "Unvan ve Telefonu Düzenle" }).click();
  await card.getByLabel("Unvan").fill(title);
  await card.getByLabel("Telefon").fill("+90 212 000 00 00");
  await card.getByRole("button", { name: "Kaydet" }).click();
  await expect(card.getByText("Profil kaydedildi.")).toBeVisible();
  await expect(card).toContainText(title);
  await expect(card).toContainText("+90 212 000 00 00");
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }
}
