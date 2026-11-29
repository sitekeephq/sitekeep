/**
 * #206 section 1: Escape closes the search panel and the badge does not outlive the folder, the file row menu
 * (⋮ and right-click), the Durum column, the folder tree edge resizes instead of selecting text.
 */
import { test, expect, runState } from "../support/fixtures";

test("search panel closes with Escape; row menu opens with ⋮ and right-click; tree edge resizes", async ({ page }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const mk = async (name: string) => {
    const r = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name } });
    expect(r.ok(), await r.text()).toBe(true);
    return ((await r.json()) as { id: string }).id;
  };
  const a = await mk(`Menü A ${run}`);
  const b = await mk(`Menü B ${run}`);
  const fileName = `menu-${run}.txt`;
  const up = await page.request.post(`${api}/folders/${a}/files`, {
    multipart: { file: { name: fileName, mimeType: "text/plain", buffer: Buffer.from("menu", "utf8") } },
  });
  expect(up.ok(), await up.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${a}`);
  const row = page.getByRole("row").filter({ hasText: fileName });
  await expect(row).toBeVisible();

  // Durum holds a status (or nothing), never the "Aç" link.
  await expect(row.getByRole("link", { name: "Aç", exact: true })).toHaveCount(0);

  // Right-click: the same menu as ⋮; "Ayrıntılar" keeps the detail panel reachable.
  await row.click({ button: "right" });
  const menu = page.getByRole("menu", { name: /dosya işlemleri/i });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Aç", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await row.hover();
  await row.getByRole("button", { name: /dosya işlemleri/i }).click();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Ayrıntılar" }).click();
  await expect(page.locator("aside.drawer").getByRole("heading", { name: fileName })).toBeVisible();
  await page.locator("aside.drawer").getByRole("button", { name: "Kapat" }).click();

  // Panel: a filter counts on the button; Escape closes the panel; the badge goes away after changing folder.
  const toggle = page.getByTestId("search-panel-toggle");
  await toggle.click();
  const panel = page.getByTestId("search-panel");
  await expect(panel).toBeVisible();
  await panel.getByTestId("filter-ext").getByRole("button", { name: ".pdf" }).click();
  await expect(toggle.locator(".badge")).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.locator(".docs-tree").getByText(`Menü B ${run}`, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/files/${b}`));
  await expect(toggle.locator(".badge")).toHaveCount(0);

  // The tree edge resizes and does not start a text selection.
  const edge = page.getByRole("separator", { name: "Klasör paneli genişliği" });
  const before = Number(await edge.getAttribute("aria-valuenow"));
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 85, box.y + 220, { steps: 6 });
  await page.mouse.up();
  expect(Number(await edge.getAttribute("aria-valuenow"))).toBeGreaterThan(before + 40);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
});
