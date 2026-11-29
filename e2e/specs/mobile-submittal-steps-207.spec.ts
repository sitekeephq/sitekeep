import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("manage");

test("mobile: the submittals list shows a package card without sideways scroll", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const stamp = Date.now().toString(36);
  const r = await page.request.post(`/api/v1/projects/${project.id}/works`, { data: { typeKey: "submittal-paketi", title: `E2E mobil paket ${stamp}`, fields: { bolum: "05 12 00", disiplin: "S - Statik" } } });
  expect(r.ok(), await r.text()).toBe(true);
  await page.goto(`/projects/${project.id}/works?bolum=teknik-onaylar&q=${stamp}`);
  await expect(page.locator(".record-card-title", { hasText: `E2E mobil paket ${stamp}` })).toBeVisible({ timeout: 30_000 });
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
