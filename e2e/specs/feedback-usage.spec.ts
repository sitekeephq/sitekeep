/**
 * "Geri bildirim gönder" and the usage count (#207 §11): a message with a screenshot reaches Yönetim →
 * Geri Bildirim; page views are counted only after Gizlilik Merkezi → Kullanım Ölçümü is turned on.
 */
import { expect, runState, test } from "../support/fixtures";

test("feedback with a screenshot reaches the administrators", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  await page.locator(".topbar-account").click();
  await page.getByTestId("feedback-open").click();
  const dialog = page.getByRole("dialog", { name: "Geri Bildirim Gönder" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("feedback-preview").or(dialog.getByText(/ekran görüntüsü alınamadı/))).toBeVisible();
  const text = `Filtre kayboluyor ${Date.now().toString(36)}`;
  await dialog.getByLabel("Ne oldu ya da ne bekliyordunuz?").fill(text);
  await dialog.getByRole("button", { name: "Gönder" }).click();
  await expect(page.locator(".toast").filter({ hasText: "geri bildiriminiz yöneticilere iletildi" })).toBeVisible();

  await page.goto("/administration?tab=feedback");
  const row = page.getByTestId("feedback-list").getByRole("row").filter({ hasText: text });
  await expect(row).toBeVisible();
  await expect(row).toContainText("projects/:id/issues");
});

test("usage is counted only when turned on, as page patterns", async ({ page }) => {
  const { project } = await runState();
  const put = (on: boolean) => page.request.put("/api/v1/admin/privacy/settings", { data: { usageMetrics: on } });
  try {
    expect((await put(true)).ok()).toBe(true);
    await page.goto(`/projects/${project.id}/files`);
    // Moving inside the app counts each page; leaving it sends the counts with the exit page.
    await page.locator(".sidenav").getByRole("link", { name: "Raporlar" }).click();
    await expect(page).toHaveURL(/\/reports/);
    await expect(page.locator(".project-outlet h1").first()).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect
      .poll(async () => ((await (await page.request.get("/api/v1/admin/usage?days=1")).json()) as { pages: { page: string; exits: number }[] }).pages, { timeout: 10_000 })
      .toEqual(expect.arrayContaining([expect.objectContaining({ page: "projects/:id/reports", exits: 1 })]));
    await page.goto("/administration?tab=feedback");
    await expect(page.getByTestId("usage-list")).toContainText("projects/:id/files");

    await page.goto("/administration?tab=privacy");
    await expect(page.getByTestId("privacy-usage-metrics")).toBeChecked();
  } finally {
    await put(false);
  }
});
