import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * Administration -> Projects (#207 P2), shared by the desktop and the iPhone spec: archive and unarchive a
 * project (read-only while archived), save it to the company template library, and copy it into a new project.
 */
export async function adminProjectsFlow(page: Page, request: APIRequestContext, phone: boolean) {
  const s = randomUUID().slice(0, 5).toUpperCase();
  const code = `ARC-${s}`;
  const res = await request.post("/api/v1/projects", { data: { code, name: `Arşiv ${s}`, template: "iso19650" } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const project = (await res.json()) as { id: string };

  await page.goto("/administration?tab=projects");
  const section = page.getByTestId("admin-projects");
  await section.getByRole("searchbox", { name: "Projelerde ara" }).fill(code);
  const row = section.getByTestId(`admin-project-${code}`);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `Arşiv ${s} projesini arşivle` }).click();
  await page.getByRole("dialog", { name: "Projeyi Arşivle" }).getByRole("button", { name: "Arşivle" }).click();
  await expect(row).toBeHidden();

  // Archived: read-only on the server, listed under "Arşivlenmiş".
  const patch = await request.patch(`/api/v1/projects/${project.id}`, { data: { name: "Değişmemeli" } });
  expect(patch.status()).toBe(403);
  await section.getByTestId("admin-projects-status").selectOption("archived");
  await expect(row).toBeVisible();
  await expect(row.getByText("Arşivlenmiş")).toBeVisible();
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }
  await row.getByRole("button", { name: `Arşiv ${s} projesini geri al` }).click();
  await page.getByRole("dialog", { name: "Projeyi Geri Al" }).getByRole("button", { name: "Geri Al" }).click();
  await expect(row).toBeHidden();

  // Company template library: save the project's structure, then remove it.
  const library = page.getByTestId("template-library");
  await library.scrollIntoViewIfNeeded();
  const tpl = await request.post("/api/v1/admin/project-templates", { data: { sourceProjectId: project.id, name: `Şablon ${s}` } });
  expect(tpl.ok(), await tpl.text()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId(`project-template-Şablon ${s}`)).toBeVisible();

  // Copy from an existing project: structure only, a new project opens.
  await page.goto("/home");
  await page.getByRole("button", { name: "Yeni proje" }).click();
  const dialog = page.getByRole("dialog", { name: "Yeni Proje" });
  await dialog.getByTestId("new-project-copy").click();
  const copy = dialog.getByTestId("copy-project");
  await copy.getByLabel("Kaynak proje").selectOption(project.id);
  await copy.getByLabel("Proje adı").fill(`Kopya ${s}`);
  await copy.getByLabel("Proje kodu").fill(`CPY-${s}`);
  await copy.getByRole("button", { name: /Oluştur/ }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}/, { timeout: 30_000 });
}
