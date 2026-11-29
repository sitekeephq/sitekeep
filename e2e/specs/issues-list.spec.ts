import { expect, runState, test } from "../support/project-features";

async function seed(request: import("@playwright/test").APIRequestContext, tag: string) {
  const { project } = await runState();
  const make = async (title: string) => {
    const r = await request.post(`/api/v1/projects/${project.id}/issues`, { data: { title, priority: "normal" } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()) as { id: string; number: number };
  };
  return { project, a: await make(`${tag} Isıtma borusu`), b: await make(`${tag} Kapı kasası`) };
}

test("issues list: search, column chooser, bulk edit and Excel export", async ({ page, request }) => {
  const tag = `L${Date.now().toString(36)}`;
  const { project, a, b } = await seed(request, tag);
  await page.goto(`/projects/${project.id}/issues`);

  // Search narrows the list and shows a chip.
  await page.getByPlaceholder("Sorunlarda ara…").fill(`${tag} Isıtma`);
  await expect(page.getByRole("row", { name: new RegExp(`${tag} Isıtma`) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`${tag} Kapı`) })).toHaveCount(0);
  await page.getByPlaceholder("Sorunlarda ara…").fill(tag);

  // "Sıradaki taraf" and "Sorumlu" are columns; the chooser hides one.
  await expect(page.getByRole("columnheader", { name: "Sıradaki taraf" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Sorumlu" })).toBeVisible();
  await page.getByRole("button", { name: "Sütunlar" }).click();
  await page.getByRole("dialog", { name: "Sütunlar" }).getByLabel("Sorumlu").uncheck();
  await expect(page.getByRole("columnheader", { name: "Sorumlu" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sütunlar" }).click();

  // Bulk edit: pick both rows, set the priority.
  for (const n of [a.number, b.number]) await page.getByRole("row", { name: new RegExp(`#${n} `) }).getByRole("checkbox").check();
  await page.getByRole("button", { name: /Seçilenleri düzenle \(2\)/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Öncelik").selectOption("high");
  await dialog.getByRole("button", { name: /2 soruna uygula/ }).click();
  await expect(dialog.getByText("2 sorun güncellendi.")).toBeVisible();
  await dialog.locator(".dialog-actions").getByRole("button", { name: "Kapat" }).click();
  expect(((await (await request.get(`/api/v1/projects/${project.id}/issues/${a.id}`)).json()) as { priority: string }).priority).toBe("high");

  // Excel export of the picked rows.
  const res = await request.get(`/api/v1/projects/${project.id}/issues/export?format=xlsx&ids=${a.id},${b.id}`);
  expect(res.ok()).toBe(true);
  expect(res.headers()["content-type"]).toContain("spreadsheetml");
  await expect(page.getByRole("link", { name: "Excel" })).toBeVisible();
});
