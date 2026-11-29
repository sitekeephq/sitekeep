import type { Page } from "@playwright/test";
import { expect, runState } from "./fixtures";

/**
 * Page tours (#207 P3), shared by the desktop and the iPhone spec: the tour stays on the page, Esc closes it.
 * `section` / `text`: the page and a word of its first step; `ready`: an element the page shows once loaded.
 */
export async function pageTourFlow(page: Page, { section = "issues", text = "Sorunlar", ready = ".project-outlet input[type=search]" }: { section?: string; text?: string; ready?: string } = {}) {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/${section}`);
  // The tour finds its targets when it starts: wait for the page, not only the shell.
  await expect(page.locator(".project-outlet h1").first()).toBeVisible();
  await expect(page.locator(ready).first()).toBeVisible();
  const url = page.url();
  await page.locator('[data-testid="page-tour-start"]:visible').click();
  const tour = page.getByTestId("page-tour");
  await expect(tour).toBeVisible();
  await expect(tour).toContainText(text);
  const total = Number((await tour.locator(".muted.small").first().textContent())!.split("/")[1]!.trim());
  expect(total).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < total; i++) {
    // The bubble never covers the highlighted element.
    const ring = (await page.locator(".page-tour-ring").boundingBox())!;
    const bubble = (await tour.boundingBox())!;
    const inner = { x: ring.x + 4, y: ring.y + 4, w: ring.width - 8, h: ring.height - 8 };
    const overlap = bubble.x < inner.x + inner.w && inner.x < bubble.x + bubble.width && bubble.y < inner.y + inner.h && inner.y < bubble.y + bubble.height;
    if (inner.h < 500) expect(overlap, `step ${i}`).toBe(false);
    // The highlight is never wider or taller than the screen (#289 T4).
    const vp = page.viewportSize()!;
    expect(inner.x + inner.w, `step ${i} right edge`).toBeLessThanOrEqual(vp.width + 1);
    expect(inner.h, `step ${i} height`).toBeLessThanOrEqual(vp.height * 0.5 + 1);
    expect(bubble.x + bubble.width, `step ${i} bubble right edge`).toBeLessThanOrEqual(vp.width + 1);
    await tour.getByRole("button", { name: "İleri" }).click();
  }
  await tour.getByRole("button", { name: "Bitir" }).click();
  await expect(tour).toHaveCount(0);
  expect(page.url()).toBe(url);
  const again = page.locator('[data-testid="page-tour-start"]:visible');
  await expect(again).toHaveAccessibleName(/Turu Tekrarla/);
  await page.locator('[data-testid="page-tour-start"]:visible').click();
  await expect(tour).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  expect(page.url()).toBe(url);
}
