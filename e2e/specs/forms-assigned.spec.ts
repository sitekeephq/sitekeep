import type { APIRequestContext, APIResponse } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { seedTemplate } from "../support/form-seed";

needsModules("field");

async function expectJson<T>(response: APIResponse, operation: string): Promise<T> {
  if (!response.ok()) throw new Error(`${operation} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

const isoDay = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString("sv-SE");
};

test("an assigned form shows its assignee and due date, and is on Bugün with its due date", async ({ page, request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const me = await expectJson<{ id: string; name: string }>(await request.get("/api/v1/auth/me"), "current user");
  const name = `E2E Atanmış ${Date.now().toString(36)}`;
  const template = await seedTemplate(request, project.id, name);
  const due = isoDay(-1);
  const form = await expectJson<{ id: string; assigneeUserId: string; dueDate: string; canAssign: boolean }>(
    await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: template.id, assigneeUserId: me.id, dueDate: due } }),
    "assigned form",
  );
  expect(form.assigneeUserId).toBe(me.id);
  expect(form.dueDate).toBe(due);

  // Bugün: the draft is mine, with its (overdue) due date.
  await page.goto(`/projects/${project.id}/today`);
  const row = page.locator(".today-row", { hasText: name }).first();
  await expect(row).toBeVisible();
  await expect(row.locator(".error")).toBeVisible();

  // The form page: the assignee and due date, editable by the author.
  await page.goto(`/projects/${project.id}/forms/${form.id}`);
  const bar = page.getByTestId("form-assignment");
  await expect(bar).toBeVisible();
  const newDue = isoDay(5);
  await bar.locator('input[type="date"]').fill(newDue);
  await bar.getByRole("button", { name: "Atamayı Kaydet" }).click();
  await expect(bar.getByRole("button", { name: "Atamayı Kaydet" })).toBeDisabled();
  const after = await expectJson<{ dueDate: string; overdue: boolean }>(await request.get(`/api/v1/projects/${project.id}/forms/${form.id}`), "reload");
  expect(after.dueDate).toBe(newDue);
  expect(after.overdue).toBe(false);
});

test("a form is assigned only to a project member, and bad dates are refused", async ({ request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const template = await seedTemplate(request, project.id, `E2E Üye ${Date.now().toString(36)}`);
  const stranger = await request.post(`/api/v1/projects/${project.id}/forms`, {
    data: { templateId: template.id, assigneeUserId: "00000000-0000-4000-8000-000000000001" },
  });
  expect(stranger.status()).toBe(400);
  const badDate = await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: template.id, dueDate: "31-12-2026" } });
  expect(badDate.status()).toBe(400);
});

test("a template gets a repeat schedule from its Tekrar dialog; an invalid schedule is refused", async ({ page, request, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const me = await expectJson<{ id: string }>(await request.get("/api/v1/auth/me"), "current user");
  const name = `E2E Periyodik ${Date.now().toString(36)}`;
  const template = await seedTemplate(request, project.id, name);

  const invalid = await request.put(`/api/v1/projects/${project.id}/form-templates/${template.id}/schedule`, {
    data: { schedule: { every: "monthly", day: 31, assigneeUserId: me.id, dueDays: 1, startDate: isoDay(1) } },
  });
  expect(invalid.status()).toBe(400);

  await page.goto(`/projects/${project.id}/forms`);
  await page.getByRole("button", { name: "Şablonlar" }).click();
  const card = page.locator(".grid-cards .card", { has: page.getByText(name, { exact: true }) });
  await card.getByRole("button", { name: "Tekrar" }).click();
  const dialog = page.getByRole("dialog", { name: /Tekrar takvimi/ });
  await dialog.getByRole("checkbox").check();
  await dialog.locator("select").first().selectOption("weekdays");
  await dialog.locator("select").nth(1).selectOption(me.id);
  await dialog.getByRole("button", { name: "Kaydet" }).click();
  await expect(dialog).toBeHidden();

  const saved = await expectJson<{ schedule: { every: string; assigneeUserId: string } | null }>(
    await request.get(`/api/v1/projects/${project.id}/form-templates/${template.id}/schedule`),
    "schedule",
  );
  expect(saved.schedule?.every).toBe("weekdays");
  expect(saved.schedule?.assigneeUserId).toBe(me.id);

  // Clearing it.
  await expectJson(await request.put(`/api/v1/projects/${project.id}/form-templates/${template.id}/schedule`, { data: { schedule: null } }), "clear");
  const cleared = await expectJson<{ schedule: unknown }>(await request.get(`/api/v1/projects/${project.id}/form-templates/${template.id}/schedule`), "schedule");
  expect(cleared.schedule).toBeNull();
});
