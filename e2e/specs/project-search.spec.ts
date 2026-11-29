/**
 * Project search (#207): Ctrl+K opens one search box for files, issues, works and model elements,
 * grouped by type; Enter opens the result and Esc closes the box. On an iPhone the same from the
 * Ara button, with no sideways scroll.
 */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";

async function project(request: import("@playwright/test").APIRequestContext, s: string) {
  const created = await request.post("/api/v1/projects", { data: { code: `PS${s}`, name: `Arama ${s}` } });
  expect(created.ok()).toBe(true);
  const p = (await created.json()) as { id: string };
  const issue = await request.post(`/api/v1/projects/${p.id}/issues`, { data: { title: `Zemin kotu ${s}` } });
  expect(issue.ok()).toBe(true);
  return { id: p.id, issue: (await issue.json()) as { id: string } };
}

test("Ctrl+K searches the project, grouped, and Enter opens the issue", async ({ page, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toUpperCase();
  const p = await project(request, s);
  await page.goto(`/projects/${p.id}/today`);
  await expect(page.getByRole("button", { name: "Projede ara" }).first()).toBeAttached();
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Projede ara" });
  await expect(box).toBeVisible();
  await box.getByRole("combobox").fill(`Zemin kotu ${s}`);
  await expect(box.getByRole("heading", { name: "Sorunlar" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${p.id}/issues/${p.issue.id}`));
  await page.keyboard.press("Control+k");
  await expect(box).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
});
