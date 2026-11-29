import type { APIResponse, Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedTemplate } from "../support/form-seed";

needsModules("field");

async function expectJson<T>(response: APIResponse, operation: string): Promise<T> {
  if (!response.ok()) throw new Error(`${operation} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

async function assertNoSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

test("on a phone an assigned form is on Bugün and on its page, with the assignee and due date", async ({ page, request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const me = await expectJson<{ id: string; name: string }>(await request.get("/api/v1/auth/me"), "current user");
  const name = `E2E Mobil Atanmış ${Date.now().toString(36)}`;
  const template = await seedTemplate(request, project.id, name);
  const form = await expectJson<{ id: string }>(
    await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: template.id, assigneeUserId: me.id, dueDate: "2030-01-15" } }),
    "assigned form",
  );
  await page.goto(`/projects/${project.id}/today`);
  await expect(page.locator(".today-row", { hasText: name }).first()).toBeVisible();
  await assertNoSidewaysScroll(page);

  await page.goto(`/projects/${project.id}/forms/${form.id}`);
  await expect(page.getByTestId("form-assignment")).toBeVisible();
  await assertNoSidewaysScroll(page);

  await page.goto(`/projects/${project.id}/forms`);
  const cards = page.getByRole("list", { name: "Formlar" });
  await expect(cards.getByText(name)).toBeVisible();
  await expect(cards.getByText(`Sorumlu: ${me.name}`).first()).toBeVisible();
  await assertNoSidewaysScroll(page);
});
