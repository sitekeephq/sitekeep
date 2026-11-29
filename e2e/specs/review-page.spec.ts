import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { json, seedDxfReview, seedTwoStepReview } from "../support/review-page";

/**
 * Review page (#207): the review's files side by side, a stamp that stays inside the review until it
 * is released to the file, files added / removed while the review runs, and back to the previous step.
 */

async function answerPrompt(page: Page, title: string, text: string) {
  const dialog = page.getByRole("dialog", { name: title });
  await dialog.locator("input").fill(text);
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toHaveCount(0);
}

test("review page: side by side, review-scoped stamp, files in and out, back one step", async ({ page, request }) => {
  const { project, review, first, extra, v1 } = await seedTwoStepReview(request);
  await page.goto(`/projects/${project.id}/reviews/${review.id}`);
  const ws = page.getByTestId("review-workspace");
  await expect(ws).toBeVisible();

  // Add a file while the review runs.
  await page.getByRole("button", { name: "Dosya Ekle" }).click();
  const picker = page.getByRole("dialog", { name: "Dosya Versiyonu Ekle" });
  await picker.getByPlaceholder("Dosya adı veya öznitelik ara…").fill(extra);
  await picker.getByRole("row", { name: new RegExp(extra.replace(/\./g, "\\.")) }).click();
  await picker.getByRole("button", { name: "Ekle" }).click();
  await expect(ws.getByText(extra)).toBeVisible();

  // Side by side: both files open.
  await ws.getByRole("button", { name: "Yan Yana Göster" }).click();
  await ws.getByLabel("Sağ").selectOption({ label: `${extra} (V1)` });
  const left = page.getByTestId("review-pane-0");
  await expect(left.getByTestId("review-overlay-1")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("review-pane-1").getByTestId("review-overlay-1")).toBeVisible({ timeout: 30_000 });

  // A stamp on the first file: listed in the review, not among the file's own markups.
  await left.getByRole("button", { name: "Kaşe" }).click();
  await left.getByTestId("review-overlay-1").click({ position: { x: 40, y: 40 } });
  await expect(left.getByTestId("review-markups")).toContainText("Onaylandı");
  const own = await json<unknown[]>(await request.get(`/api/v1/projects/${project.id}/versions/${v1}/markups`), "file markups");
  expect(own).toHaveLength(0);

  // Released: now one of the file's markups too.
  await left.getByRole("button", { name: "Dosyaya Aktar" }).click();
  await page.getByRole("dialog", { name: "İşaretlemeyi Aktar" }).getByRole("button", { name: "Dosyaya Aktar" }).click();
  await expect(left.getByText("Aktarıldı")).toBeVisible();
  const released = await json<unknown[]>(await request.get(`/api/v1/projects/${project.id}/versions/${v1}/markups`), "file markups");
  expect(released).toHaveLength(1);

  // Remove the added file again, with a reason.
  await ws.locator("li", { hasText: extra }).getByRole("button", { name: "Çıkar" }).click();
  await answerPrompt(page, "Dosyayı İncelemeden Çıkar", "Yanlış dosya");
  await expect(ws.locator("li", { hasText: extra })).toHaveCount(0);

  // Back to the previous step.
  await page.getByRole("button", { name: "Önceki Adıma Döndür" }).click();
  await answerPrompt(page, "Önceki Adıma Döndür", "Kontrol yeniden yapılmalı");
  await expect(page.getByText('"Onay" adımından "Kontrol" adımına geri gönderildi')).toBeVisible();
  const detail = await json<{ stepIndex: number; actions: { kind: string }[] }>(
    await request.get(`/api/v1/projects/${project.id}/reviews/${review.id}`),
    "detail",
  );
  expect(detail.stepIndex).toBe(0);
  expect(detail.actions.map((a) => a.kind)).toEqual(expect.arrayContaining(["files_added", "files_removed", "return_step"]));
  void first;
});

test("review page: a DXF opens in the drawing viewer inside the pane", async ({ page, request }) => {
  const { project, review, v } = await seedDxfReview(request);
  await page.goto(`/projects/${project.id}/reviews/${review.id}`);
  const ws = page.getByTestId("review-workspace");
  await ws.getByRole("button", { name: "Yan Yana Göster" }).click();
  const left = page.getByTestId("review-pane-0");
  await expect(left.getByTestId("review-cad")).toBeVisible({ timeout: 60_000 });
  await expect(left.locator(".cad-layers .cad-layer").filter({ hasText: "DUVAR" })).toBeVisible({ timeout: 60_000 });
  await expect(left.getByRole("link", { name: "Görüntüleyicide Aç" })).toHaveAttribute("href", `/projects/${project.id}/open/${v}`);
});
