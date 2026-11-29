/** #207 folder upload on a phone: the preview becomes cards, fits the screen and the fix-in-place field is reachable. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

async function assertNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("iPhone folder upload preview", async ({ page }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const target = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `MKlasör ${run}` } })).json()) as { id: string }).id;
  const root = mkdtempSync(path.join(os.tmpdir(), "sk-mup-"));
  const pack = path.join(root, `Mobil-${run}`);
  mkdirSync(path.join(pack, "Alt"), { recursive: true });
  writeFileSync(path.join(pack, "bir.txt"), "1");
  writeFileSync(path.join(pack, "Alt", "iki.txt"), "2");

  await page.goto(`/projects/${project.id}/files/${target}`);
  await expect(page.getByTestId("upload-button")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("upload-button").click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await page.getByTestId("upload-folder-input").setInputFiles(pack);
  const dialog = page.getByRole("dialog", { name: /Yükle/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("upload-row")).toHaveCount(2);
  await expect(dialog.getByTestId("upload-version").first()).toBeVisible();
  const b = (await dialog.boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await assertNoSidewaysScroll(page);
  await dialog.getByRole("button", { name: "2 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V1" })).toHaveCount(2);
  await assertNoSidewaysScroll(page);
});
