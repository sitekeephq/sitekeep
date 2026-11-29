import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { projectFile, uploadProjectFile, uploadServerIfc } from "../support/seed-files";

/** Model sets bound to folders and the "Önizleme yok" badge (#207 P2). Shared by the desktop and the iPhone project. */
async function assertNoSidewaysScroll(page: Page) {
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
}

async function makeFolder(request: APIRequestContext, projectId: string, parentId: string, name: string): Promise<string> {
  const contents = await (await request.get(`/api/v1/projects/${projectId}/folders/${parentId}/contents`)).json();
  const parent = contents.folders[0]?.id ?? parentId;
  const res = await request.post(`/api/v1/projects/${projectId}/folders`, { data: { parentId: parent, name } });
  if (!res.ok()) throw new Error(`folder failed (${res.status()}): ${await res.text()}`);
  return (await res.json()).id;
}

test("a model set bound to a folder lists its models and badges one without a preview", async ({ page, request }) => {
  test.setTimeout(300_000);
  const { project } = await runState();
  const stamp = Date.now().toString(36);
  const folder = await makeFolder(request, project.id, project.rootFolderId, `Setklasoru ${stamp}`);
  const good = await uploadServerIfc(request, project.id, folder, "coord-arch.ifc", `e2e-iyi-${stamp}.ifc`);
  const bad = await uploadProjectFile(request, project.id, folder, `e2e-bozuk-${stamp}.ifc`, Buffer.from("not an ifc file"), "application/x-step");
  await expect
    .poll(async () => (await projectFile(request, project.id, bad.fileId)).latest.derivativeStatus, { timeout: 90_000, intervals: [500, 1_000, 2_000] })
    .toBe("failed");

  await page.goto(`/projects/${project.id}/coordination/sets`);
  await page.getByRole("button", { name: "+ Yeni Model Seti", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Yeni Model Seti" });
  await dialog.getByLabel("Ad", { exact: true }).fill(`Klasör seti ${stamp}`);
  // The folder choice offers real folders; the bad model carries the badge in the model list.
  await dialog.getByLabel("Bağlı klasörler").selectOption({ label: await folderLabel(dialog, `Setklasoru ${stamp}`) });
  await expect(dialog.getByRole("button", { name: /Klasör bağlantısını kaldır/ })).toBeVisible();
  await expect(dialog.locator(".row").filter({ hasText: `e2e-bozuk-${stamp}` }).getByTestId("no-preview-badge")).toHaveAttribute("data-reason", "failed");
  await assertNoSidewaysScroll(page);
  await dialog.getByRole("button", { name: "Kaydet" }).click();
  await expect(dialog).toHaveCount(0);

  const row = page.getByRole("row").filter({ hasText: `Klasör seti ${stamp}` });
  await expect(row).toContainText(good.name);
  await expect(row).toContainText("klasörden");
  const badge = row.getByTestId("no-preview-badge");
  await expect(badge).toHaveCount(1);
  await expect(badge).toHaveText("Önizleme yok");
  await expect(badge).toHaveAttribute("title", /dönüştürülürken hata/);
  await assertNoSidewaysScroll(page);

  // A model that arrives later joins without editing the set; one that leaves the folder drops out.
  const late = await uploadServerIfc(request, project.id, folder, "coord-mep.ifc", `e2e-gec-${stamp}.ifc`);
  await page.reload();
  const setRow = page.getByRole("row").filter({ hasText: `Klasör seti ${stamp}` });
  await expect(setRow).toBeVisible({ timeout: 30_000 });
  await expect(setRow).toContainText(late.name);
  const del = await request.delete(`/api/v1/projects/${project.id}/files/${late.fileId}`);
  expect(del.ok()).toBe(true);
  await page.reload();
  await expect(setRow).toBeVisible({ timeout: 30_000 });
  await expect(setRow).not.toContainText(late.name);
});

async function folderLabel(dialog: ReturnType<Page["getByRole"]>, contains: string): Promise<string> {
  const option = dialog.getByLabel("Bağlı klasörler").locator("option").filter({ hasText: contains }).first();
  await expect(option).toBeAttached();
  return (await option.textContent())!;
}
