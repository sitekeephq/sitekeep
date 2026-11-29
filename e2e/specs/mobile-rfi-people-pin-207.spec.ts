import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("manage");

test("mobile: the new RFI form offers co-reviewers, watchers and attachments without sideways scroll", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/works?bolum=bilgi-talepleri&yeni=rfi&markup=00000000-0000-4000-8000-000000000000&baslik=Mobil`);
  const dialog = page.getByRole("dialog", { name: /Yeni/ });
  await expect(dialog.getByText("Ortak inceleyenler", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText("İzleyenler", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Ek ekle" })).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
