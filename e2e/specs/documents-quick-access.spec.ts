/**
 * #207 P2 Documents: free-form attributes switch, favourites and recently opened files in the quick
 * access list, and making an old version current again.
 */
import { test, expect, runState } from "../support/fixtures";

test("documents: free-form switch, favourites, recent files, make an old version current", async ({ page }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const folder = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Hızlı ${run}` } });
  const folderId = ((await folder.json()) as { id: string }).id;
  const fileName = `hizli-${run}.txt`;
  let fileId = "";
  for (const text of ["birinci", "ikinci"]) {
    const up = await page.request.post(`${api}/folders/${folderId}/files`, {
      multipart: { file: { name: fileName, mimeType: "text/plain", buffer: Buffer.from(text, "utf8") } },
    });
    expect(up.ok(), await up.text()).toBe(true);
    fileId = ((await up.json()) as { results: { fileId: string }[] }).results[0]!.fileId;
  }

  // Project settings: the switch hides the free attribute input and the server refuses new keys.
  await page.goto(`/projects/${project.id}/settings?sekme=oznitelikler`);
  const sw = page.getByTestId("free-attributes-switch");
  await expect(sw).toBeChecked();
  await sw.uncheck();
  await expect(sw).not.toBeChecked();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${folderId}?file=${fileId}`);
  const drawer = page.locator("aside.drawer");
  await expect(drawer.getByRole("heading", { name: fileName })).toBeVisible();
  await expect(drawer.getByPlaceholder("Serbest öznitelik adı")).toHaveCount(0);

  // Favourite: the star, then the quick access list.
  await drawer.getByTestId("file-favourite").click();
  await expect(drawer.getByTestId("file-favourite")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("quick-favourites").click();
  await expect(page.getByTestId("quick-list-favourites")).toContainText(fileName);

  // Make V1 current again: V3 with V1's content.
  await drawer.getByTestId("promote-v1").click();
  await page.getByRole("dialog").getByRole("button", { name: "Güncel yap" }).click();
  await expect(drawer.getByText("V1 yeniden güncel yapıldı")).toBeVisible();
  const detail = (await (await page.request.get(`${api}/files/${fileId}`)).json()) as {
    currentVersion: number;
    latest: { id: string };
  };
  expect(detail.currentVersion).toBe(3);
  expect(await (await page.request.get(`${api}/versions/${detail.latest.id}/download`)).text()).toBe("birinci");

  // Recently opened: the download above counts.
  await page.getByTestId("quick-recent").click();
  await expect(page.getByTestId("quick-list-recent")).toContainText(fileName);

  // Switch back on for the other specs.
  expect((await page.request.put(`${api}/document-settings`, { data: { freeAttributes: true } })).ok()).toBe(true);
});
