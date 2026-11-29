/**
 * Project members (#207): search and filters, multi-select with a bulk role, and invitations from a
 * CSV file that are created only when the button is pressed (rows with problems never). The same on
 * an iPhone: no sideways scroll.
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";

async function noSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

test("members: search, bulk role, CSV invitations only on the button", async ({ page, request }) => {
  test.setTimeout(120_000);
  const s = randomUUID().slice(0, 6).toUpperCase();
  const created = await request.post("/api/v1/projects", { data: { code: `MB${s}`, name: `Toplu Üye ${s}` } });
  expect(created.ok()).toBe(true);
  const project = (await created.json()) as { id: string };
  const names = [`Alfa ${s}`, `Beta ${s}`];
  for (const [i, name] of names.entries()) {
    const email = `u${i}-${s.toLowerCase()}@example.com`;
    const u = await request.post("/api/v1/users", { data: { email, name, password: "Gecerli-Sifre-2026", companyId: null, isAdmin: false } });
    expect(u.ok()).toBe(true);
    const roles = (await (await request.get(`/api/v1/projects/${project.id}/roles`)).json()) as { id: string; name: string }[];
    const add = await request.post(`/api/v1/projects/${project.id}/members`, { data: { email, roleId: roles[0]!.id } });
    expect(add.ok()).toBe(true);
  }

  await page.goto(`/projects/${project.id}/settings?sekme=uyeler`);
  const search = page.getByLabel("Ad veya e-posta ara");
  await search.fill(`Alfa ${s}`);
  await expect(page.getByRole("row", { name: new RegExp(`Alfa ${s}`) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`Beta ${s}`) })).toHaveCount(0);
  await search.fill(s);
  await page.getByLabel("Gösterilen tüm üyeleri seç").check();
  const bulk = page.getByRole("region", { name: "Toplu işlemler" });
  await expect(bulk).toContainText("seçildi");
  await bulk.getByLabel("Rol…").selectOption({ index: 1 });
  await bulk.getByRole("button", { name: "Rol ekle" }).click();
  await noSidewaysScroll(page);

  await page.getByRole("button", { name: "CSV ile davet et" }).click();
  const email = `davet-${s.toLowerCase()}@example.com`;
  await page.getByLabel("CSV dosyası seç").setInputFiles({
    name: "uyeler.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`e-posta;ad\n${email};Davetli ${s}\nyanlis;Hatalı\n`),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Geçersiz e-posta adresi");
  const before = (await (await request.get(`/api/v1/projects/${project.id}/invitations`)).json()).invitations as { email: string }[];
  expect(before.some((i) => i.email === email)).toBe(false);
  await noSidewaysScroll(page);
  await dialog.getByRole("button", { name: "1 kişiyi davet et" }).click();
  await expect(dialog.getByText("Tamam")).toBeVisible();
  const after = (await (await request.get(`/api/v1/projects/${project.id}/invitations`)).json()).invitations as { email: string }[];
  expect(after.some((i) => i.email === email)).toBe(true);
});
