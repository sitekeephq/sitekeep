import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("manage");

test("mobile: the works list shows cards, no sideways scroll, and the new filters", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const title = `E2E mobile list ${Date.now().toString(36)}`;
  const r = await page.request.post(`/api/v1/projects/${project.id}/works`, { data: { typeKey: "aksiyon", title } });
  expect(r.ok(), await r.text()).toBe(true);
  await page.goto(`/projects/${project.id}/works?q=${encodeURIComponent(title)}`);
  await expect(page.locator(".record-card-title", { hasText: title })).toBeVisible({ timeout: 20_000 });
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Filtreler" }).click();
  const filters = page.getByRole("dialog", { name: "Filtreler" });
  await expect(filters.getByLabel("Sıradaki taraf")).toBeVisible();
  await expect(filters.getByLabel("Sorumlu")).toBeVisible();
});
