import { test, expect, runState } from "../support/fixtures";

// These specs test the service worker itself (the config blocks it for the others).
test.use({ serviceWorkers: "allow" });

/**
 * Offline queue conflicts (#207 "Offline and mobile"): an issue changed offline while someone else
 * changed it on the server waits on the sync screen; "Sunucudakini Koru" drops the offline change.
 * The administrator's switch turns offline mode off and the app removes what it kept.
 */
test("an offline edit that conflicts with a newer version waits for the user's choice", async ({ page, context, request }) => {
  const { project } = await runState();
  const created = await (await request.post(`/api/v1/projects/${project.id}/issues`, { data: { title: `Çakışma ${Date.now()}` } })).json();

  await page.goto(`/projects/${project.id}/issues/${created.id}`);
  const panel = page.locator("aside.panel.right");
  await expect(panel.getByRole("heading", { name: created.title })).toBeVisible();
  await page.waitForLoadState("networkidle");

  await context.setOffline(true);
  // Status change made offline (the issue detail's status select).
  await panel.locator("label", { hasText: /^Durum$/ }).locator("xpath=following-sibling::select[1]").selectOption("in_progress");
  await expect(panel.getByText("Bağlantı yok: bu cihaza kaydedildi.", { exact: false })).toBeVisible();

  // Meanwhile on the server (the test's request context is not offline).
  const changed = await request.patch(`/api/v1/projects/${project.id}/issues/${created.id}`, { data: { title: `${created.title} (ofis)` } });
  expect(changed.ok()).toBe(true);

  await context.setOffline(false);
  const indicator = page.getByTestId("offline-indicator");
  await expect(indicator).toBeVisible({ timeout: 30_000 });
  await indicator.click();
  const item = page.getByTestId("sync-item");
  await expect(item).toContainText("Çakışma", { timeout: 30_000 });
  await expect(item).toContainText(`${created.title} (ofis)`);
  await item.getByRole("button", { name: "Sunucudakini Koru" }).click();
  await expect(page.getByTestId("sync-item")).toHaveCount(0);

  const now = await (await request.get(`/api/v1/projects/${project.id}/issues/${created.id}`)).json();
  expect(now.title).toBe(`${created.title} (ofis)`);
  expect(now.status).toBe("open");
});

test("offline mode turned off by the administrator removes the worker", async ({ page, request }) => {
  await page.goto("/home");
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.active, undefined, { timeout: 30_000 });
  expect((await request.put("/api/v1/admin/settings/offline", { data: { enabled: false } })).ok()).toBe(true);
  try {
    await page.reload();
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), { timeout: 30_000 })
      .toBe(0);
    await expect.poll(() => page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("sitekeep-")).length)).toBe(0);
  } finally {
    await request.put("/api/v1/admin/settings/offline", { data: { enabled: true } });
  }
});
