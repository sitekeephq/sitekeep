import type { Page } from "@playwright/test";
import { expect, runState } from "./fixtures";
import { uploadServerIfc } from "./seed-files";

/**
 * 3D viewer panels (#207): model tree, element search, saved views on the server with sharing and `?view=`
 * links, and the 2D/3D split view. Shared by the desktop and the iPhone spec.
 */
export async function viewerPanelsFlow(page: Page, phone: boolean) {
  const { project } = await runState();
  const stamp = Date.now().toString(36);
  const ifc = await uploadServerIfc(page.request, project.id, project.rootFolderId, "sample-wall.ifc", `e2e-views-${stamp}.ifc`);
  await page.goto(`/projects/${project.id}/viewer?v=${ifc.versionId}`);
  await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 90_000 });

  const openPanel = async (label: string) => {
    if (phone) {
      await page.getByRole("button", { name: "Diğer" }).click();
      await page.getByRole("menuitemcheckbox", { name: label }).click();
    } else await page.getByRole("button", { name: label, exact: true }).click();
  };

  // Model tree: storeys of the model.
  await openPanel("🌳 Model Ağacı");
  const tree = page.getByRole("region", { name: "Model ağacı" });
  await expect(tree).toBeVisible();
  await expect(tree.getByRole("tree")).toBeVisible({ timeout: 30_000 });

  // Element search.
  await openPanel("🔍 Ara");
  await expect(page.getByRole("region", { name: "Ara" })).toBeVisible();

  // Saved view: stored on the server, shared with the project, opened by its link.
  await openPanel("★ Görünümler");
  const views = page.getByRole("region", { name: "Kayıtlı görünümler" });
  await views.getByLabel("Görünümün adı").fill(`E2E görünüm ${stamp}`);
  await views.getByRole("button", { name: "Bu görünümü kaydet" }).click();
  await expect(views.getByRole("button", { name: `E2E görünüm ${stamp} görünümünü aç` })).toBeVisible();
  await expect(page).toHaveURL(/[?&]view=[0-9a-f-]{36}/);
  const list = (await (await page.request.get(`/api/v1/projects/${project.id}/viewer-views`)).json()) as { id: string; name: string; visibility: string; versionIds: string[] }[];
  const saved = list.find((v) => v.name === `E2E görünüm ${stamp}`)!;
  expect(saved.visibility).toBe("project");
  expect(saved.versionIds).toEqual([ifc.versionId]);
  if (phone) {
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  }

  // Sharing: only me.
  await views.locator("xpath=..").getByRole("button", { name: "Paylaşım…" }).click();
  const share = page.getByRole("dialog", { name: "Görünümleri ve Seçim Kümelerini Paylaş" });
  await share.getByLabel(`E2E görünüm ${stamp} kimlerle paylaşılsın`).selectOption("private");
  await expect
    .poll(async () => ((await (await page.request.get(`/api/v1/projects/${project.id}/viewer-views/${saved.id}`)).json()) as { visibility: string }).visibility)
    .toBe("private");
  await share.locator(".dialog-actions").getByRole("button", { name: "Kapat" }).click();

  // The link alone (no ?v=) loads the view's model.
  await page.goto(`/projects/${project.id}/viewer?view=${saved.id}`);
  await expect(page).toHaveURL(new RegExp(`v=${ifc.versionId}`), { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 90_000 });

  // 2D/3D split view.
  if (phone) {
    await page.getByRole("button", { name: "Diğer" }).click();
    await page.getByRole("menuitemcheckbox", { name: "◧ 2B/3B" }).click();
  } else await page.getByRole("button", { name: "◧ 2B/3B" }).click();
  const split = page.getByRole("region", { name: "2B çizim" });
  await expect(split.getByLabel("Yan yana açılacak çizim")).toBeVisible();
  await split.getByRole("button", { name: "2B görünümü kapat" }).click();
  await expect(split).toHaveCount(0);
}
