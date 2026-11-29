/**
 * Search by naming standard fields (issue #191 B7, docs/features/DOCUMENT_SEARCH.md): the
 * "İsimlendirme alanları" filters of the Ara ve Süz panel show the codes with their labels from the
 * standard and narrow the results (codes of one field ORed, fields ANDed).
 */
import { test, expect, runState } from "../support/fixtures";

test("filters the search by naming standard fields read from the file names", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const api = page.request;
  const tag = `N${Date.now().toString(36).toUpperCase()}`;
  const standard = await api.post(`/api/v1/projects/${project.id}/naming-standards`, {
    data: {
      name: `E2E kodlama ${tag}`,
      delimiter: "-",
      fields: [
        { name: "Proje", type: "list", values: [{ code: tag, description: "E2E" }] },
        { name: "Disiplin", type: "list", values: [{ code: "D1", description: "Kaba İnşaat" }, { code: "D2", description: "İnce İşler" }] },
        { name: "Aşama", type: "list", values: [{ code: "K", description: "Kesin Proje" }, { code: "U", description: "Uygulama" }] },
        { name: "Sıra", type: "number", digits: 3 },
      ],
    },
  });
  expect(standard.ok(), await standard.text()).toBe(true);
  const folder = await api.post(`/api/v1/projects/${project.id}/folders`, { data: { parentId: project.rootFolderId, name: `Kodlu ${tag}` } });
  expect(folder.ok(), await folder.text()).toBe(true);
  const folderId = ((await folder.json()) as { id: string }).id;
  const bound = await api.patch(`/api/v1/projects/${project.id}/folders/${folderId}`, { data: { namingStandardId: ((await standard.json()) as { id: string }).id } });
  expect(bound.ok(), await bound.text()).toBe(true);
  for (const name of [`${tag}-D1-K-001.txt`, `${tag}-D1-U-002.txt`, `${tag}-D2-K-003.txt`]) {
    const res = await api.post(`/api/v1/projects/${project.id}/folders/${folderId}/files`, {
      multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name, "utf8") } },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }

  await page.goto(`/projects/${project.id}/files`);
  await page.getByTestId("search-panel-toggle").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("radio", { name: "Tüm Klasörler" }).check();
  const fields = panel.getByTestId("filter-name-fields");
  await expect(fields).toContainText("İsimlendirme alanları");
  // DİSİPLİN = D1 and AŞAMA = K: one file; the label comes from the standard's code list, the count
  // from the files in scope (#191: multi-select with counts).
  const d1 = fields.getByTestId("name-field-Disiplin").getByRole("button", { name: /^D1 — Kaba İnşaat/ });
  await expect(d1).toHaveText("D1 — Kaba İnşaat (2)");
  await d1.click();
  await fields.getByTestId("name-field-Aşama").getByRole("button", { name: /^K — Kesin Proje/ }).click();
  await expect(d1).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByTestId("search-live-count")).toHaveText("~1 dosya");
  await panel.getByRole("searchbox", { name: "Arama metni" }).fill(tag);
  await panel.getByRole("button", { name: "Ara", exact: true }).click();
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-count")).toHaveText("1 dosya");
  await expect(results.getByTestId("search-hit")).toContainText(`${tag}-D1-K-001.txt`);

  // A second Aşama code is ORed: K or U.
  await results.getByTestId("search-edit").click();
  await fields.getByTestId("name-field-Aşama").getByRole("button", { name: /^U — Uygulama/ }).click();
  await panel.getByRole("button", { name: "Ara", exact: true }).click();
  await expect(results.getByTestId("search-count")).toHaveText("2 dosya");
});
