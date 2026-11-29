import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/project-features";
import { E2E_FIXTURES, uploadProjectFile } from "../support/seed-files";

test("an issue is pinned (phone) on a sheet and the issue shows the sheet preview", async ({ page, request }) => {
  test.setTimeout(120_000);
  const code = `PIN-${Date.now().toString(36).toUpperCase()}`;
  const res = await request.post("/api/v1/projects", { data: { code, name: `${code} Pin`, template: "iso19650" } });
  expect(res.ok(), await res.text()).toBe(true);
  const project = (await res.json()) as { id: string; rootFolderId: string };
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, "A-101 Kat Planı.pdf", await readFile(path.join(E2E_FIXTURES, "takeoff-plan.pdf")), "application/pdf");
  const version = ((await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;

  await page.goto(`/projects/${project.id}/view/${version}`);
  await page.getByRole("button", { name: "Sorun iğnesi" }).click();
  await page.locator("svg.pdf-overlay").click({ position: { x: 120, y: 90 } });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("Pafta üzerinde iğneli sorun");
  await dialog.getByRole("button", { name: "Oluştur" }).click();
  await dialog.getByRole("link", { name: "Aç" }).click();
  await expect(page).toHaveURL(/\/issues\/[0-9a-f-]+/);
  await expect(page.getByTestId("issue-sheet-preview")).toBeVisible({ timeout: 30_000 });
});
