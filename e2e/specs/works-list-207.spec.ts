import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("manage");

test("works list: next-party and responsible columns, column chooser, bulk due date, Excel link", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const stamp = Date.now().toString(36);
  const ids: string[] = [];
  for (const n of [1, 2]) {
    const r = await page.request.post(`/api/v1/projects/${project.id}/works`, { data: { typeKey: "aksiyon", title: `E2E bulk ${n} ${stamp}` } });
    expect(r.ok(), await r.text()).toBe(true);
    ids.push(((await r.json()) as { id: string }).id);
  }
  await page.goto(`/projects/${project.id}/works?q=${stamp}`);
  const table = page.locator("table.works-table");
  await expect(table.getByRole("columnheader", { name: "Sıradaki taraf" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Sorumlu" })).toBeVisible();

  await page.getByRole("button", { name: "Sütunlar" }).click();
  await page.getByRole("group", { name: "Sütunlar" }).getByLabel("Sorumlu").uncheck();
  await expect(table.getByRole("columnheader", { name: "Sorumlu" })).toHaveCount(0);
  await page.getByRole("group", { name: "Sütunlar" }).getByLabel("Sorumlu").check();

  await expect(page.getByRole("link", { name: "Excel" })).toHaveAttribute("href", /\/works\/export\?.*format=xlsx/);

  await table.getByLabel("Tümünü seç").check();
  const bulk = page.getByRole("group", { name: "Toplu düzenleme" });
  await expect(bulk.getByText("2 seçili")).toBeVisible();
  await bulk.getByLabel("Termin").fill("2031-03-15");
  await bulk.getByRole("button", { name: "Uygula" }).click();
  await expect(page.getByRole("status")).toContainText("2 güncellendi");
  for (const id of ids) {
    const w = await (await page.request.get(`/api/v1/projects/${project.id}/works/${id}`)).json();
    expect(w.dueDate).toBe("2031-03-15");
  }
});
