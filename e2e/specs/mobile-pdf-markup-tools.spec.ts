import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/project-features";
import { E2E_FIXTURES, uploadProjectFile } from "../support/seed-files";

test("PDF viewer: page scale, measurement, stamp and publishing drafts (#207 P2) (phone)", async ({ page, request }) => {
  test.setTimeout(120_000);
  const code = `PMT-${Date.now().toString(36).toUpperCase()}`;
  const res = await request.post("/api/v1/projects", { data: { code, name: `${code} Ölçü`, template: "iso19650" } });
  expect(res.ok(), await res.text()).toBe(true);
  const project = (await res.json()) as { id: string; rootFolderId: string };
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, "A-102 Kat Planı.pdf", await readFile(path.join(E2E_FIXTURES, "takeoff-plan.pdf")), "application/pdf");
  const version = ((await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;

  await page.goto(`/projects/${project.id}/view/${version}`);
  const overlay = page.locator("svg.pdf-overlay");
  await expect(overlay).toBeVisible({ timeout: 30_000 });

  // Drawing scale 1:100: a 72-point (one inch) line is 2,54 m.
  await page.getByLabel("Sayfa ölçeği").selectOption("100");
  await expect(page.getByLabel("Sayfa ölçeği")).toContainText("Ölçek 1:100");

  // Measure by clicking two points and finishing.
  await page.getByRole("button", { name: "Ölçü", exact: true }).click();
  await overlay.click({ position: { x: 40, y: 60 } });
  await overlay.click({ position: { x: 140, y: 60 } });
  await page.getByTestId("pdf-finish").click();
  await expect(overlay.locator("text").filter({ hasText: / m$/ }).first()).toBeVisible();

  // A stamp with its default kind.
  await page.getByRole("button", { name: "Kaşe", exact: true }).click();
  await expect(page.getByLabel("Kaşe türü")).toHaveValue("approved");
  await overlay.click({ position: { x: 100, y: 140 } });
  await expect(overlay.locator("text").filter({ hasText: "ONAYLANDI" })).toBeVisible();

  // Three drafts (scale, measure, stamp) are published together after a confirmation.
  const publish = page.getByTestId("pdf-publish-drafts");
  await expect(publish).toContainText("3");
  await publish.click();
  await page.getByRole("dialog").getByRole("button", { name: "Yayınla" }).click();
  await expect(publish).toHaveCount(0);
  const markups = (await (await request.get(`/api/v1/projects/${project.id}/versions/${version}/markups`)).json()) as { published: boolean; shapes: { type: string }[] }[];
  expect(markups.map((m) => [m.shapes[0]!.type, m.published])).toEqual([
    ["scale", true],
    ["measure", true],
    ["stamp", true],
  ]);
});
