import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";
import { uploadIfcBuffer } from "./seed-files";
import { generateSiteIfc } from "./site-ifc";

/** The product tour's card. */
export function productTour(page: Page): Locator {
  return page.getByTestId("product-tour");
}

/** Starts the product tour from the top bar (desktop) or the account menu (phone). */
export async function startProductTourFromMenu(page: Page) {
  const wide = page.locator(".topbar-tour");
  if (await wide.isVisible()) await wide.click();
  else {
    await page.locator(".topbar-account").click();
    await page.locator(".menu-item-tour").click();
  }
  await expect(productTour(page)).toBeVisible();
}

/** The highlight stays on the screen and the card never covers it (#289 T4). */
export async function expectCardBesideHighlight(page: Page, label: string) {
  const card = productTour(page);
  await expect(card).toBeVisible();
  const ring = (await page.locator(".tour-ring").boundingBox())!;
  const box = (await card.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(ring.y, `${label}: ring top`).toBeGreaterThanOrEqual(-1);
  expect(ring.x + ring.width, `${label}: ring right edge`).toBeLessThanOrEqual(vp.width + 1);
  expect(ring.y + ring.height, `${label}: ring bottom edge`).toBeLessThanOrEqual(vp.height + 1);
  expect(box.x + box.width, `${label}: card right edge`).toBeLessThanOrEqual(vp.width + 1);
  // The centred fallback box (no target) is not a highlight.
  if (ring.height <= 96 && ring.width >= vp.width - 60) return;
  const overlap = box.x < ring.x + ring.width - 1 && ring.x < box.x + box.width - 1 && box.y < ring.y + ring.height - 1 && ring.y < box.y + box.height - 1;
  expect(overlap, `${label}: card over the highlight`).toBe(false);
}

async function json<T>(res: import("@playwright/test").APIResponse, what: string): Promise<T> {
  if (!res.ok()) throw new Error(`${what} failed (${res.status()}): ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * A fresh project with a two-level folder path to a ready IFC (the demo projects' "… / S16 / 01-Mimari"
 * in small), so the tour's steps do not depend on what other specs left in the shared project.
 */
export async function tourProject(page: Page) {
  const stamp = Date.now().toString(36).slice(-6).toUpperCase();
  const project = await json<{ id: string; rootFolderId: string }>(
    await page.request.post("/api/v1/projects", { data: { code: `TUR${stamp}`, name: `Tur ${stamp}` } }),
    "project",
  );
  const api = `/api/v1/projects/${project.id}`;
  const outer = await json<{ id: string }>(await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: "01-Tasarım" } }), "folder");
  const inner = await json<{ id: string }>(await page.request.post(`${api}/folders`, { data: { parentId: outer.id, name: "S16" } }), "folder");
  const ifc = await uploadIfcBuffer(page.request, project.id, inner.id, `tur-${stamp}.ifc`, Buffer.from(generateSiteIfc(1, 2).text));
  return { project, folders: [outer.id, inner.id], versionId: ifc.versionId };
}

/**
 * Walks the whole product tour (#289): started on another page it waits for İleri (T2); the counter goes up
 * by one with a fixed total, so no step is skipped (T1); it goes down the folders to the model, opens it and
 * waits until the model is in the scene (T5); then the modules and the page tour button (T3); the card never
 * covers the highlight (T4).
 */
export async function walkProductTour(page: Page) {
  const { project, versionId } = await tourProject(page);
  await page.goto(`/projects/${project.id}/issues`);
  await expect(page.locator(".project-outlet h1")).toBeVisible();
  await startProductTourFromMenu(page);
  const tour = productTour(page);
  const progress = tour.getByTestId("product-tour-progress");
  await expect(tour.getByTestId("product-tour-navigate-note")).toContainText("Bugün");
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/issues`));
  const total = Number((await progress.textContent())!.split("/")[1]!.trim());
  expect(total).toBeGreaterThanOrEqual(15);
  const seen: string[] = [];
  for (let n = 1; n <= total; n++) {
    await expect(progress).toHaveText(`${n} / ${total}`, { timeout: 15_000 });
    const id = (await tour.getAttribute("data-step"))!;
    seen.push(id);
    if (id === "folder-0") await expect(tour.getByRole("heading")).toHaveText("Klasör: 01-Tasarım");
    if (id === "folder-1") await expect(tour.getByRole("heading")).toHaveText("Klasör: S16");
    if (id === "nav-viewer") await expect(page).toHaveURL(new RegExp(`/viewer\\?(.*&)?v=${versionId}`));
    if (id === "viewer-hud") {
      await expect(tour.getByTestId("product-tour-loading")).toHaveCount(0, { timeout: 90_000 });
      await expect(page.locator('[data-tour="viewer-hud"][data-loaded]')).toBeVisible();
    }
    // Let the step find and measure its target before checking the layout.
    await page.waitForTimeout(250);
    await expectCardBesideHighlight(page, id);
    await tour.getByRole("button", { name: n === total ? "Bitir" : "İleri" }).click();
  }
  await expect(tour).toHaveCount(0);
  expect(seen.slice(0, 5)).toEqual(["nav-today", "today-grid", "nav-files", "files-tree", "files-upload"]);
  for (const id of ["folder-0", "folder-1", "docs-meta", "open-model", "nav-viewer", "viewer-models", "viewer-hud", "nav-works", "nav-issues"]) expect(seen).toContain(id);
  expect(seen.at(-1)).toBe("page-tours");
}
