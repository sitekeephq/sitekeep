/**
 * #207 Documents: "Öznitelikleri Düzenle (n)" on search results. The files come from two folders with
 * different attributes; each row offers its own folder's attributes and "—" for the others.
 */
import { test, expect, runState } from "../support/fixtures";

test("search results: edit attributes of files from two folders in one grid", async ({ page }) => {
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = `SA${Date.now().toString(36).toUpperCase()}`;
  const folder = async (name: string) => ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name } })).json()) as { id: string }).id;
  const a = await folder(`Mimari ${run}`);
  const b = await folder(`Statik ${run}`);
  const def = async (name: string) => ((await (await page.request.post(`${api}/attribute-definitions`, { data: { name, type: "text" } })).json()) as { id: string }).id;
  const blok = await def(`Blok ${run}`);
  const kat = await def(`Kat ${run}`);
  await page.request.post(`${api}/folders/${a}/attribute-bindings/${blok}`);
  await page.request.post(`${api}/folders/${a}/attribute-bindings/${kat}`);
  await page.request.post(`${api}/folders/${b}/attribute-bindings/${blok}`);
  const upload = async (folderId: string, name: string) => {
    const up = await page.request.post(`${api}/folders/${folderId}/files`, { multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name, "utf8") } } });
    expect(up.ok(), await up.text()).toBe(true);
    return ((await up.json()) as { results: { fileId: string }[] }).results[0]!.fileId;
  };
  const fa = await upload(a, `${run}-mimari.txt`);
  const fb = await upload(b, `${run}-statik.txt`);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files`);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("radio", { name: "Tüm Klasörler" }).check();
  await panel.getByRole("searchbox", { name: "Arama metni" }).fill(run);
  await panel.getByRole("button", { name: "Ara", exact: true }).click();
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-hit")).toHaveCount(2);
  await results.getByRole("checkbox", { name: /Tümünü seç/i }).check();
  await page.getByTestId("bulk-attributes").click();
  const grid = page.getByTestId("bulk-attributes-grid");
  await expect(grid.getByRole("columnheader", { name: new RegExp(`Blok ${run}`) })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: new RegExp(`Kat ${run}`) })).toBeVisible();
  const rowB = grid.getByRole("row").filter({ hasText: `${run}-statik.txt` });
  await expect(rowB.getByRole("textbox")).toHaveCount(1);
  await expect(rowB).toContainText("—");
  await grid.getByRole("row").filter({ hasText: `${run}-mimari.txt` }).getByRole("textbox").first().fill("A");
  await grid.getByRole("row").filter({ hasText: `${run}-mimari.txt` }).getByRole("textbox").nth(1).fill("3");
  await rowB.getByRole("textbox").fill("B");
  await page.getByTestId("bulk-attributes-save").click();
  await expect(grid).toHaveCount(0);
  const attrs = async (id: string) => ((await (await page.request.get(`${api}/files/${id}`)).json()) as { attributes: Record<string, string> }).attributes;
  expect(await attrs(fa)).toMatchObject({ [`Blok ${run}`]: "A", [`Kat ${run}`]: "3" });
  expect(await attrs(fb)).toEqual({ [`Blok ${run}`]: "B" });
});
