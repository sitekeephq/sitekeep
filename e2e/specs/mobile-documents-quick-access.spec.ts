/** #207 P2 Documents on the iPhone: the quick access list above the files and the favourite star. */
import { test, expect, runState } from "../support/fixtures";

test("documents on the iPhone: favourite a file and find it in the quick access list", async ({ page }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const folder = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Telefon ${run}` } });
  const folderId = ((await folder.json()) as { id: string }).id;
  const fileName = `tel-${run}.txt`;
  const up = await page.request.post(`${api}/folders/${folderId}/files`, {
    multipart: { file: { name: fileName, mimeType: "text/plain", buffer: Buffer.from("x", "utf8") } },
  });
  const fileId = ((await up.json()) as { results: { fileId: string }[] }).results[0]!.fileId;

  await page.goto(`/projects/${project.id}/files/${folderId}?file=${fileId}`);
  const drawer = page.locator("aside.drawer");
  await expect(drawer.getByRole("heading", { name: fileName })).toBeVisible();
  await drawer.getByTestId("file-favourite").click();
  await expect(drawer.getByTestId("file-favourite")).toHaveAttribute("aria-pressed", "true");
  await drawer.getByRole("button", { name: "Kapat" }).click();

  await page.getByTestId("quick-favourites").click();
  const list = page.getByTestId("quick-list-favourites");
  await expect(list).toContainText(fileName);
  await list.getByText(fileName).click();
  await expect(drawer.getByRole("heading", { name: fileName })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
