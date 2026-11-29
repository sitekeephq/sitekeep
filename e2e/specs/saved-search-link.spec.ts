/** #207 P3: a link to a saved search opens Documents and runs it; "Bağlantıyı Kopyala" makes that link. */
import { test, expect, runState } from "../support/fixtures";

test("saved search: the link runs the search, the panel copies it and offers sharing", async ({ page, context }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const tag = `ARAMA${Date.now().toString(36).toUpperCase()}`;
  const up = await page.request.post(`${api}/folders/${project.rootFolderId}/files`, {
    multipart: { file: { name: `${tag}-plan.txt`, mimeType: "text/plain", buffer: Buffer.from("plan", "utf8") } },
  });
  expect(up.ok(), await up.text()).toBe(true);
  const saved = await page.request.post(`${api}/saved-searches`, { data: { name: `Kayıt ${tag}`, params: { q: tag } } });
  const id = ((await saved.json()) as { id: string }).id;

  await page.goto(`/projects/${project.id}/files?arama=${id}`);
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  await expect(results.getByTestId("search-hit")).toContainText(`${tag}-plan.txt`);

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("tab", { name: /Kayıtlı Aramalar/ }).click();
  const row = panel.locator("li").filter({ hasText: `Kayıt ${tag}` });
  await expect(row.getByTestId("saved-share")).toBeVisible();
  await row.getByTestId("saved-copy-link").click();
  await expect(row.getByTestId("saved-copy-link")).toHaveText("Kopyalandı");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/files?arama=${id}`);
});
