/**
 * #207 Documents, Priority 1: bulk Move / Copy / Edit attributes on the selection, the column chooser
 * (remembered per user), and the folder tree with search, "show in tree" and windowed rows for a large tree.
 */
import { test, expect, runState } from "../support/fixtures";

test("bulk move, copy and attribute grid; column chooser sticks; large tree is windowed and searchable", async ({ page }) => {
  test.setTimeout(180_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const mk = async (parentId: string, name: string) => {
    const r = await page.request.post(`${api}/folders`, { data: { parentId, name } });
    expect(r.ok(), await r.text()).toBe(true);
    return ((await r.json()) as { id: string }).id;
  };
  const src = await mk(project.rootFolderId, `Kaynak ${run}`);
  const dst = await mk(project.rootFolderId, `Hedef ${run}`);
  const names = [`a-${run}.txt`, `b-${run}.txt`, `c-${run}.txt`];
  for (const n of names) {
    const up = await page.request.post(`${api}/folders/${src}/files`, {
      multipart: { file: { name: n, mimeType: "text/plain", buffer: Buffer.from(n, "utf8") } },
    });
    expect(up.ok(), await up.text()).toBe(true);
  }
  const def = await page.request.post(`${api}/attribute-definitions`, { data: { name: `Disiplin ${run}`, type: "text" } });
  expect(def.ok(), await def.text()).toBe(true);
  const defId = ((await def.json()) as { id: string }).id;
  expect((await page.request.post(`${api}/folders/${src}/attribute-bindings/${defId}`)).ok()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${src}`);
  const row = (n: string) => page.getByRole("row").filter({ hasText: n });
  await expect(row(names[0]!)).toBeVisible();

  // Attribute grid: fill the first row, fill down, save.
  await row(names[0]!).getByRole("checkbox").check();
  await row(names[1]!).getByRole("checkbox").check();
  await page.getByTestId("bulk-attributes").click();
  const grid = page.getByTestId("bulk-attributes-grid");
  await expect(grid).toBeVisible();
  await grid.getByRole("row").filter({ hasText: names[0]! }).getByRole("textbox").fill("Mimari");
  await grid.getByRole("button", { name: "Aşağı doldur" }).click();
  await page.getByTestId("bulk-attributes-save").click();
  await expect(grid).toHaveCount(0);
  await expect(row(names[1]!)).toContainText("Mimari");
  await expect(row(names[2]!)).not.toContainText("Mimari");

  // Move the two selected files to the other folder (picker searches all folders).
  await expect(page.getByTestId("bulk-move")).toBeVisible();
  await page.getByTestId("bulk-move").click();
  await page.getByTestId("folder-picker-search").fill(`Hedef ${run}`);
  await page.getByRole("option", { name: new RegExp(`Hedef ${run}`) }).click();
  await page.getByTestId("bulk-transfer-go").click();
  await expect(page.getByTestId("bulk-transfer-summary")).toContainText("2 dosyadan 2");
  await page.locator("button.primary", { hasText: "Kapat" }).click();
  await expect(row(names[0]!)).toHaveCount(0);
  await expect(row(names[2]!)).toBeVisible();
  const moved = await page.request.get(`${api}/folders/${dst}/contents`);
  expect(((await moved.json()) as { files: { name: string }[] }).files.map((f) => f.name).sort()).toEqual([names[0], names[1]]);

  // Copy the remaining file; the original stays.
  await row(names[2]!).getByRole("checkbox").check();
  await page.getByTestId("bulk-copy").click();
  await page.getByTestId("folder-picker-search").fill(`Hedef ${run}`);
  await page.getByRole("option", { name: new RegExp(`Hedef ${run}`) }).click();
  await page.getByTestId("bulk-transfer-go").click();
  await expect(page.getByTestId("bulk-transfer-summary")).toContainText("1 dosyadan 1");
  await page.locator("button.primary", { hasText: "Kapat" }).click();
  await expect(row(names[2]!)).toBeVisible();

  // Column chooser: hide "Açıklama"; the choice is stored for the user and survives a reload.
  const descriptionHead = page.getByRole("columnheader", { name: /Açıklama/ });
  await expect(descriptionHead).toBeVisible();
  await page.getByTestId("column-chooser").click();
  await page.getByRole("group", { name: "Sütunlar" }).getByLabel("Açıklama").uncheck();
  await expect(descriptionHead).toHaveCount(0);
  await expect.poll(async () => ((await (await page.request.get("/api/v1/me/documents-view")).json()) as { hidden: string[] }).hidden).toContain("description");
  await page.reload();
  await expect(row(names[2]!)).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Açıklama/ })).toHaveCount(0);
  await page.getByTestId("column-chooser").click();
  await page.getByRole("group", { name: "Sütunlar" }).getByRole("button", { name: /Hepsini göster/ }).click();
  await expect(page.getByRole("columnheader", { name: /Açıklama/ })).toBeVisible();

  // Large tree: 150 folders under one parent; only the rows in view are in the page, the search finds a deep one.
  const big = await mk(project.rootFolderId, `Büyük ${run}`);
  for (let i = 0; i < 150; i += 8) {
    await Promise.all(Array.from({ length: Math.min(8, 150 - i) }, (_, j) => mk(big, `Alt ${String(i + j).padStart(3, "0")} ${run}`)));
  }
  const deepParent = await mk(big, `Derin ${run}`);
  const deep = await mk(deepParent, `Hedefİç ${run}`);
  await page.goto(`/projects/${project.id}/files/${big}`);
  const rows = page.locator(".folder-tree .tree-rows");
  await expect(rows).toHaveAttribute("data-rows", /^\d{3,}$/);
  expect(await page.locator(".folder-tree .tree-node").count()).toBeLessThan(80);
  await page.getByTestId("tree-search").fill(`Hedefİç ${run}`);
  const hit = page.getByTestId("tree-hits").locator(".tree-node").first();
  await expect(hit).toContainText(`Hedefİç ${run}`);
  await hit.getByRole("button", { name: /ağaçta göster/i }).click();
  await expect(page.getByTestId("tree-hits")).toHaveCount(0);
  await expect(page.locator(`.folder-tree [data-folder-id="${deep}"]`)).toBeVisible();
  await page.locator(`.folder-tree [data-folder-id="${deep}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/files/${deep}`));
});
