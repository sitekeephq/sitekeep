/**
 * Previews in sharing (docs/features/DOCUMENT_SHARING.md#view-in-the-browser): the share dialog shows small
 * previews of the files in the link (the PDF's first page, the image; the server's picture of a drawing), and a
 * signed-out recipient views the PDF and the image in the browser without downloading them. Viewing counts as
 * opened, not as downloaded.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, runState } from "../support/fixtures";
import { E2E_FIXTURES as fixtures } from "../support/seed-files";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

test("share dialog previews the files; the recipient views a PDF and an image without downloading", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Önizleme ${run}` } })).json()) as { id: string }).id;
  const files = [
    { name: `pafta-${run}.pdf`, mimeType: "application/pdf", buffer: readFileSync(path.join(fixtures, "tiny.pdf")) },
    { name: `foto-${run}.png`, mimeType: "image/png", buffer: PNG },
    { name: `cizim-${run}.dxf`, mimeType: "application/dxf", buffer: readFileSync(path.join(fixtures, "tiny.dxf")) },
  ];
  for (const file of files) {
    const up = await page.request.post(`${api}/folders/${folder}/files`, { multipart: { file } });
    expect(up.ok(), await up.text()).toBe(true);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${folder}`);
  for (const f of files) {
    const row = page.getByRole("row").filter({ hasText: f.name });
    await expect(row).toBeVisible();
    await row.getByRole("checkbox").check();
  }
  await page.getByTestId("bulk-share").click();
  await page.getByTestId("share-tab-external").click();

  // The dialog's previews: the PDF's first page and the image are pictures; the drawing shows the server's
  // picture once it is drawn (documents-file-thumbnails.spec.ts), its type until then.
  const strip = page.getByTestId("share-preview");
  await expect(strip.getByTestId("share-preview-card")).toHaveCount(3);
  const card = (name: string) => strip.locator(`[data-testid="share-preview-card"][title="${name}"]`);
  await expect(card(files[0]!.name)).toHaveAttribute("data-state", "image", { timeout: 30_000 });
  await expect(card(files[0]!.name).locator("img")).toBeVisible();
  await expect(card(files[1]!.name)).toHaveAttribute("data-state", "image");
  await expect(card(files[2]!.name)).toHaveAttribute("data-state", /^(image|preparing|loading)$/);

  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-created")).toBeVisible();
  const url = await page.getByTestId("share-url").inputValue();

  // The recipient (no session, English page): View on the PDF and the image (and on the drawing, in 2D:
  // documents-share-view-3d.spec.ts).
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await visitor.newPage();
  let downloads = 0;
  guest.on("download", () => downloads++);
  await guest.goto(url);
  const items = guest.getByTestId("share-items");
  await expect(items).toContainText(files[0]!.name);
  const itemRow = (name: string) => items.getByRole("row").filter({ hasText: name });
  await expect(itemRow(files[2]!.name).getByTestId("share-view")).toHaveCount(1);
  // Each row's small picture, drawn by the server (POST /public/shares/thumbnail; not counted as opened).
  for (const f of files.slice(0, 2)) {
    const thumb = itemRow(f.name).getByTestId("share-item-thumb");
    await expect(thumb).toHaveAttribute("data-state", "image", { timeout: 60_000 });
    await expect(thumb.locator("img")).toBeVisible();
    // The page is opened on its own and loads its own layout: the picture keeps its fixed size and the name sits beside it, centred.
    const box = (await thumb.boundingBox())!;
    expect(Math.round(box.width)).toBe(72);
    expect(Math.round(box.height)).toBe(54);
    const name = (await thumb.locator("xpath=following-sibling::span[1]").boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - (name.y + name.height / 2))).toBeLessThan(4);
  }
  // A chat app fetching the link gets the generic card only (the token is in the fragment).
  const unfurl = await (await visitor.request.get("/share")).text();
  expect(unfurl).toMatch(/<meta property="og:image" content="https?:\/\/[^"]+\/brand\/sitekeep-og\.png"/);
  expect(unfurl).not.toContain(files[0]!.name);
  expect((await visitor.request.get("/brand/sitekeep-og.png")).headers()["content-type"]).toBe("image/png");

  await itemRow(files[0]!.name).getByTestId("share-view").click();
  const viewer = guest.getByTestId("share-viewer");
  await expect(viewer.getByTestId("share-viewer-page").first()).toBeVisible({ timeout: 30_000 });
  await guest.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  await itemRow(files[1]!.name).getByTestId("share-view").click();
  await expect(guest.getByTestId("share-viewer-image")).toBeVisible();
  await guest.keyboard.press("Escape");
  expect(downloads).toBe(0);
  await visitor.close();

  // The sender's list: opened, not downloaded.
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByRole("row").filter({ hasText: files[0]!.name }).getByRole("checkbox").check();
  await page.getByTestId("bulk-share").click();
  const links = page.getByTestId("share-links");
  await expect(links.getByTestId("share-seen").first()).not.toContainText("Henüz açılmadı");
  await expect(links.getByTestId("share-downloaded").first()).toContainText("İndirilmedi");
});
