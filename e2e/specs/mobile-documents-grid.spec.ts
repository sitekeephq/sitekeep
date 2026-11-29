/**
 * #207 on a phone: selecting files shows the bulk actions (Taşı, Kopyala, Öznitelikler) in the toolbar, the move
 * dialog fits the screen and nothing scrolls sideways; the column chooser (a desktop tool) stays out of the way.
 */
import type { Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

async function assertNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("iPhone bulk move from select mode", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const mk = async (name: string) => {
    const r = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name } });
    return ((await r.json()) as { id: string }).id;
  };
  const src = await mk(`MKaynak ${run}`);
  const dst = await mk(`MHedef ${run}`);
  const name = `mobil-toplu-${run}.txt`;
  const up = await page.request.post(`${api}/folders/${src}/files`, {
    multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name, "utf8") } },
  });
  expect(up.ok(), await up.text()).toBe(true);

  await page.goto(`/projects/${project.id}/files/${src}`);
  await expect(page.getByText(name)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("column-chooser")).toHaveCount(0);
  await page.getByRole("button", { name: "Diğer" }).click();
  await page.getByRole("menu").getByText("Seç", { exact: true }).click();
  await page.getByRole("checkbox", { name: new RegExp(name) }).check();
  await expect(page.getByTestId("bulk-move")).toBeVisible();
  await assertNoSidewaysScroll(page);
  await page.getByTestId("bulk-move").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await dialog.getByTestId("folder-picker-search").fill(`MHedef ${run}`);
  await dialog.getByRole("option", { name: new RegExp(`MHedef ${run}`) }).click();
  await dialog.getByTestId("bulk-transfer-go").click();
  await expect(dialog.getByTestId("bulk-transfer-summary")).toBeVisible();
  await assertNoSidewaysScroll(page);
  await dialog.locator("button.primary", { hasText: "Kapat" }).click();
  const moved = await page.request.get(`${api}/folders/${dst}/contents`);
  expect(((await moved.json()) as { files: { name: string }[] }).files.map((f) => f.name)).toEqual([name]);
});
