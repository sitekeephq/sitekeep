/** #207 sharing on a phone: the share dialog fits the screen and the public link page does not scroll sideways. */
import type { Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

async function assertNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("iPhone share dialog and public link page", async ({ page, browser }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const name = `mobil-paylas-${run}.txt`;
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `MPaylaşım ${run}` } })).json()) as { id: string }).id;
  const up = await page.request.post(`${api}/folders/${folder}/files`, {
    multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name, "utf8") } },
  });
  expect(up.ok(), await up.text()).toBe(true);

  await page.goto(`/projects/${project.id}/files/${folder}`);
  await expect(page.getByText(name)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Diğer" }).click();
  await page.getByRole("menu").getByText("Seç", { exact: true }).click();
  await page.getByRole("checkbox", { name: new RegExp(name) }).check();
  await page.getByTestId("bulk-share").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await assertNoSidewaysScroll(page);
  await dialog.getByTestId("share-tab-external").click();
  await dialog.getByTestId("share-create").click();
  const url = await dialog.getByTestId("share-url").inputValue();
  await assertNoSidewaysScroll(page);

  const visitor = await browser.newContext({ viewport: page.viewportSize()!, storageState: { cookies: [], origins: [] }, isMobile: true, hasTouch: true });
  const guest = await visitor.newPage();
  await guest.goto(url);
  await expect(guest.getByTestId("share-items")).toContainText(name);
  await assertNoSidewaysScroll(guest);
  await visitor.close();
});
