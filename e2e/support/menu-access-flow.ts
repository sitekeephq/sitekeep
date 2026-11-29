import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * Proje Ayarları → Modüller → Menü ve İzinler (#207 P2), shared by the desktop and the iPhone spec: every menu
 * entry is listed, an entry taken out of the menu disappears from the project menu, and a role level is saved.
 */
export async function menuAccessFlow(page: Page, request: APIRequestContext, phone: boolean) {
  const s = randomUUID().slice(0, 5).toUpperCase();
  const res = await request.post("/api/v1/projects", { data: { code: `MNU-${s}`, name: `Menü ${s}` } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const project = (await res.json()) as { id: string };

  await page.goto(`/projects/${project.id}/settings?sekme=moduller`);
  const section = page.getByTestId("menu-access");
  await expect(section.getByRole("heading", { name: "Menü ve İzinler" })).toBeVisible();
  for (const entry of ["today", "works", "files", "viewer", "issues", "reports"]) await expect(section.getByTestId(`menu-entry-${entry}`)).toBeVisible();
  await expect(section.getByRole("checkbox", { name: "Dokümanlar menüde görünsün" })).toBeDisabled();
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }

  await section.getByRole("checkbox", { name: "Raporlar menüde görünsün" }).uncheck();
  await section.getByRole("combobox", { name: "Sorunlar: Diğer Üyeler erişimi" }).selectOption("view");
  await section.getByRole("button", { name: "Kaydet" }).click();
  await expect(section.getByRole("status")).toContainText("Kaydedildi");

  const saved = (await (await request.get(`/api/v1/projects/${project.id}/menu-access`)).json()) as { hidden: string[]; access: Record<string, Record<string, string>> };
  expect(saved.hidden).toEqual(["reports"]);
  expect(saved.access.issues?.["*"]).toBe("view");

  // The project menu no longer offers Raporlar (the administrator still reaches the page by its address).
  const nav = page.locator("nav.sidenav-scroll");
  // By address: on the phone the menu sits in a closed drawer, where links have no accessible role.
  await expect(nav.locator('a[href$="/issues"]')).toHaveCount(1);
  await expect(nav.locator('a[href$="/reports"]')).toHaveCount(0);
}
