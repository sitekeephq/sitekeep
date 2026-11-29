/**
 * Project members on an iPhone (#207): the toolbar, the bulk bar and the CSV dialog fit the screen.
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";

async function noSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

test("iPhone: members toolbar, bulk bar and CSV dialog fit the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toUpperCase();
  const created = await request.post("/api/v1/projects", { data: { code: `MM${s}`, name: `Mobil Üye ${s}` } });
  expect(created.ok()).toBe(true);
  const project = (await created.json()) as { id: string };
  await page.goto(`/projects/${project.id}/settings?sekme=uyeler`);
  await expect(page.getByLabel("Ad veya e-posta ara")).toBeVisible();
  await page.getByLabel("Gösterilen tüm üyeleri seç").check();
  await expect(page.getByRole("region", { name: "Toplu işlemler" })).toBeVisible();
  await noSidewaysScroll(page);
  await page.getByRole("button", { name: "CSV ile davet et" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await noSidewaysScroll(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
