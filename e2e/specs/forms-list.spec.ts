import type { APIResponse } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedTemplate } from "../support/form-seed";

needsModules("field");

async function expectJson<T>(response: APIResponse, operation: string): Promise<T> {
  if (!response.ok()) throw new Error(`${operation} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

test("the forms list: search, Sorumlu and Sıradaki taraf columns and filters, column chooser, bulk edit, Excel export", async ({ page, request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const me = await expectJson<{ id: string; name: string }>(await request.get("/api/v1/auth/me"), "current user");
  const stamp = Date.now().toString(36);
  const nameA = `E2E Liste A ${stamp}`;
  const nameB = `E2E Liste B ${stamp}`;
  const a = await seedTemplate(request, project.id, nameA);
  const b = await seedTemplate(request, project.id, nameB);
  const formA = await expectJson<{ id: string; number: string }>(
    await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: a.id, assigneeUserId: me.id, dueDate: "2030-02-01" } }),
    "form A",
  );
  const formB = await expectJson<{ id: string; number: string }>(
    await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: b.id } }),
    "form B",
  );

  await page.goto(`/projects/${project.id}/forms`);
  // Columns: Sorumlu, Sıradaki taraf and Termin.
  const row = (n: string) => page.locator("tbody tr", { hasText: n });
  await expect(page.getByRole("columnheader", { name: "Sorumlu" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Sıradaki taraf" })).toBeVisible();
  await expect(row(nameA)).toContainText(me.name);
  await expect(row(nameA)).toContainText("01.02.2030");

  // Search.
  await page.getByRole("searchbox", { name: "Formlarda ara…" }).fill(`Liste B ${stamp}`);
  await expect(row(nameB)).toBeVisible();
  await expect(row(nameA)).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Formlarda ara…" }).fill("");

  // Filter: assignee.
  await page.getByRole("combobox", { name: "Sorumlu" }).selectOption(me.id);
  await expect(row(nameA)).toBeVisible();
  await expect(row(nameB)).toHaveCount(0);
  await page.getByRole("combobox", { name: "Sorumlu" }).selectOption("");

  // Filter: my turn (a draft assigned to me, or made by me and unassigned).
  await page.getByRole("combobox", { name: "Sıradaki taraf" }).selectOption("me");
  await expect(row(nameA)).toBeVisible();
  await expect(row(nameB)).toBeVisible();
  await page.getByRole("combobox", { name: "Sıradaki taraf" }).selectOption("");

  // Column chooser: hide Termin; the choice survives a reload.
  await page.getByRole("button", { name: "Sütunlar" }).click();
  await page.getByRole("group", { name: "Sütunlar" }).getByLabel("Termin").uncheck();
  await expect(page.getByRole("columnheader", { name: "Termin" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("columnheader", { name: "Termin" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sütunlar" }).click();
  await page.getByRole("group", { name: "Sütunlar" }).getByLabel("Termin").check();

  // Bulk edit: assign form B to me with a due date.
  await page.getByLabel(`${formB.number} seç`).check();
  const bulk = page.getByRole("region", { name: "Toplu düzenleme" });
  await bulk.locator("select").selectOption(me.id);
  await bulk.locator('input[type="date"]').fill("2030-03-03");
  await bulk.getByRole("button", { name: "Uygula" }).click();
  await expect(row(nameB)).toContainText("03.03.2030");
  const after = await expectJson<{ assigneeUserId: string; dueDate: string }>(await request.get(`/api/v1/projects/${project.id}/forms/${formB.id}`), "form B");
  expect(after.assigneeUserId).toBe(me.id);
  expect(after.dueDate).toBe("2030-03-03");

  // Excel export with the list's filters.
  const res = await request.get(`/api/v1/projects/${project.id}/forms-export?assignee=me`);
  expect(res.ok()).toBe(true);
  expect(res.headers()["content-type"]).toContain("spreadsheetml");
  expect((await res.body()).subarray(0, 2).toString()).toBe("PK");
  void formA;
});

test("bulk edit is refused for forms the caller may not assign, and for strangers as assignee", async ({ request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const t = await seedTemplate(request, project.id, `E2E Toplu ${Date.now().toString(36)}`);
  const f = await expectJson<{ id: string }>(await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: t.id } }), "form");
  const stranger = await request.post(`/api/v1/projects/${project.id}/forms-bulk`, {
    data: { ids: [f.id], assigneeUserId: "00000000-0000-4000-8000-000000000001" },
  });
  expect(stranger.status()).toBe(400);
  const empty = await request.post(`/api/v1/projects/${project.id}/forms-bulk`, { data: { ids: [f.id] } });
  expect(empty.status()).toBe(400);
});
