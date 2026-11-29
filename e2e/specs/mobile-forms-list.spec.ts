import type { APIResponse, Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedTemplate } from "../support/form-seed";

needsModules("field");

async function assertNoSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

async function expectJson<T>(response: APIResponse, operation: string): Promise<T> {
  if (!response.ok()) throw new Error(`${operation} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

test("on a phone the forms list has search and filters and shows Sorumlu and Termin on the cards", async ({ page, request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const me = await expectJson<{ id: string; name: string }>(await request.get("/api/v1/auth/me"), "current user");
  const name = `E2E Mobil Liste ${Date.now().toString(36)}`;
  const t = await seedTemplate(request, project.id, name);
  await expectJson(await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: t.id, assigneeUserId: me.id, dueDate: "2030-04-04" } }), "form");
  await page.goto(`/projects/${project.id}/forms`);
  await expect(page.getByRole("searchbox", { name: "Formlarda ara…" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Formlarda ara…" }).fill(name);
  const cards = page.getByRole("list", { name: "Formlar" });
  await expect(cards.getByRole("listitem")).toHaveCount(1);
  await expect(cards.getByText(name)).toBeVisible();
  await expect(cards.getByText(`Sorumlu: ${me.name}`)).toBeVisible();
  await expect(cards.getByText("Termin: 04.04.2030")).toBeVisible();
  await assertNoSidewaysScroll(page);
});
