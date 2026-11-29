/**
 * Document search panel (docs/features/DOCUMENT_SEARCH.md, issue #191): the "Ara ve Süz" panel with
 * scope, content and filters, the query language, highlighted results with match badges, saving a
 * search, sharing it as project administrator, the "Kayıtlı Aramalar" node and recent searches.
 */
import { test, expect, runState } from "../support/fixtures";

test("searches with the panel, saves and shares the search, runs it from the folder tree", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project, modules } = await runState();
  const tag = `zx${Date.now().toString(36)}`;
  const api = page.request;
  for (const [name, text] of [
    [`e2e-arama-${tag}-tunel.txt`, `Tünel kazı raporu ${tag} istasyon`],
    [`e2e-arama-${tag}-taslak.txt`, `Taslak not ${tag}`],
  ]) {
    const res = await api.post(`/api/v1/projects/${project.id}/folders/${project.rootFolderId}/files`, {
      multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(text, "utf8") } },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }
  // Text is read by a background job: wait until the content is searchable.
  await expect
    .poll(async () => ((await (await api.get(`/api/v1/projects/${project.id}/search?q=kaz%C4%B1+${tag}`)).json()) as { total: number }).total, {
      timeout: 30_000,
    })
    .toBe(1);

  await page.goto(`/projects/${project.id}/files`);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("radio", { name: "Tüm Klasörler" }).check();
  await expect(panel.getByRole("checkbox", { name: "İçerikte de Ara" })).toBeChecked();
  await panel.getByRole("searchbox", { name: "Arama metni" }).fill(`${tag} NOT taslak`);
  await expect(panel.getByTestId("search-parsed")).toContainText(`${tag} AND NOT taslak`);
  // The live count and the type counts follow the text (#191): only types found are offered.
  await expect(panel.getByTestId("search-live-count")).toHaveText("~1 dosya");
  await expect(panel.getByTestId("filter-ext").getByRole("button", { name: ".txt (1)" })).toBeVisible();
  await expect(panel.getByTestId("filter-ext").getByRole("button", { name: /^\.pdf/ })).toHaveCount(0);
  await panel.getByTestId("filter-ext").getByRole("button", { name: ".txt (1)" }).click();
  await panel.getByRole("button", { name: "Ara", exact: true }).click();

  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  // The filter shows as a tag above the results; removing it searches again without it.
  const chips = results.getByTestId("search-filter-chips");
  await expect(chips).toContainText(".txt");
  await chips.getByRole("button", { name: /\.txt/ }).click();
  await expect(results.getByTestId("search-filter-chips")).toHaveCount(0);
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  const hit = results.getByTestId("search-hit");
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText(`e2e-arama-${tag}-tunel.txt`);
  // The name match is the highlight itself: only attribute and content matches get a badge.
  await expect(hit.getByTestId("match-name")).toHaveCount(0);
  await expect(hit.getByTestId("match-content")).toBeVisible();
  await expect(hit.locator(".search-snippet mark").first()).toHaveText(tag);
  await expect(hit.locator(".search-snippet")).toContainText("Tünel kazı raporu");

  // Sorting is offered; by name keeps the one hit.
  await results.getByTestId("search-sort").selectOption("name");
  await expect(results.getByTestId("search-hit")).toHaveCount(1);

  // Bulk actions on the selected hits: ZIP, review and a transmittal with the files linked.
  await hit.getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: "ZIP (1)" })).toBeVisible();
  if (modules.transmittals) {
    await page.getByTestId("search-transmittal").click();
    const dialog = page.getByRole("dialog", { name: "Yeni Gönderim Formu" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  await hit.getByRole("checkbox").uncheck();

  // Save the search; it shows in the Saved Searches tab and in the folder tree.
  await results.getByTestId("search-edit").click();
  await panel.getByRole("button", { name: "Aramayı Kaydet" }).click();
  await panel.getByRole("textbox", { name: "Aramanın adı" }).fill(`Tüneller ${tag}`);
  await panel.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(panel.getByRole("tab", { name: /Kayıtlı Aramalar/ })).toHaveAttribute("aria-selected", "true");
  const savedItem = panel.locator(".search-panel-saved li").filter({ hasText: `Tüneller ${tag}` });
  await expect(savedItem).toBeVisible();

  // The project administrator shares it with the whole project.
  await savedItem.getByRole("button", { name: "Paylaş" }).click();
  const share = page.getByRole("dialog", { name: `"Tüneller ${tag}" aramasını paylaş` });
  await share.getByTestId("share-project").check();
  await share.getByRole("button", { name: "Kaydet" }).click();
  await expect(savedItem.getByText("Paylaşıldı")).toBeVisible();
  await panel.getByRole("button", { name: "Kapat" }).first().click();

  await results.getByRole("button", { name: "Aramayı Kapat" }).click();
  await expect(results).toHaveCount(0);
  const tree = page.getByTestId("saved-search-tree");
  await tree.getByText(`Tüneller ${tag}`).click();
  await expect(page.getByTestId("search-results").getByTestId("search-hit")).toHaveCount(1);

  // Recent searches remember it.
  await page.getByTestId("search-panel-toggle").click();
  await expect(panel.locator(".search-panel-recent").filter({ hasText: `${tag} NOT taslak` }).first()).toBeVisible();

  const list = (await (await api.get(`/api/v1/projects/${project.id}/saved-searches`)).json()) as { id: string; name: string }[];
  for (const s of list.filter((x) => x.name.includes(tag))) await api.delete(`/api/v1/projects/${project.id}/saved-searches/${s.id}`);
});

test("reads a code as one term, reports a query it cannot read and groups one document's formats", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const tag = `kd${Date.now().toString(36)}`;
  for (const name of [`${tag}-K-401-A.txt`, `${tag}-K-401-A.csv`, `${tag}-K-301-A.txt`, `${tag}-K-101-A.txt`]) {
    const res = await page.request.post(`/api/v1/projects/${project.id}/folders/${project.rootFolderId}/files`, {
      multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(`çizim ${name}`, "utf8") } },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }

  await page.goto(`/projects/${project.id}/files`);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("radio", { name: "Tüm Klasörler" }).check();
  await panel.getByRole("checkbox", { name: "İçerikte de Ara" }).uncheck();
  const box = panel.getByRole("searchbox", { name: "Arama metni" });
  const run = panel.getByRole("button", { name: "Ara", exact: true });

  // A query that cannot be read is reported, never run as "every file".
  await box.fill("AND");
  await expect(panel.getByTestId("search-query-error")).toContainText("Sorgu anlaşılamadı");
  await expect(run).toBeDisabled();
  await box.fill(`${tag} ((`);
  await expect(panel.getByTestId("search-query-error")).toContainText("parantez");

  // "K-401 OR K-301": two codes, not every file holding K, 401 or 301.
  await box.fill(`${tag} (K-401 OR K-301)`);
  await expect(panel.getByTestId("search-query-error")).toHaveCount(0);
  await run.click();
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-count")).toHaveText("3 dosya");

  // Grouped by document code: the .txt and the .csv of K-401 are one result.
  await results.getByTestId("search-edit").click();
  await box.fill(`${tag}-K-401-A`);
  await panel.getByTestId("search-group").check();
  await run.click();
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  const hit = results.getByTestId("search-hit");
  await expect(hit).toHaveCount(1);
  await expect(hit.getByTestId("search-siblings")).toContainText(/\.(csv|txt)/);

  // A date preset and "Tümünü temizle" on the tags above the results.
  await results.getByTestId("search-edit").click();
  await panel.getByTestId("updated-presets").getByRole("button", { name: "Son 7 gün" }).click();
  await expect(panel.getByTestId("search-live-count")).toHaveText("~1 dosya");
  await run.click();
  const chips = results.getByTestId("search-filter-chips");
  await expect(chips).toContainText("Son güncelleme");
  await chips.getByTestId("search-clear-filters").click();
  await expect(results.getByTestId("search-filter-chips")).toHaveCount(0);
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
});
