import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "./fixtures";
import { uploadProjectFile } from "./seed-files";

async function json<T>(r: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }): Promise<T> {
  if (!r.ok()) throw new Error(`${r.status()}: ${await r.text()}`);
  return r.json();
}

/** Bridges between projects (#207 P3), shared by the desktop and the iPhone spec. */
export async function bridgesFlow(page: Page, request: APIRequestContext) {
  const s = randomUUID().slice(0, 4).toUpperCase();
  const a = await json<{ id: string; rootFolderId: string }>(await request.post("/api/v1/projects", { data: { code: `KA-${s}`, name: `Kaynak ${s}` } }));
  const b = await json<{ id: string }>(await request.post("/api/v1/projects", { data: { code: `KB-${s}`, name: `Hedef ${s}` } }));
  const root = (await json<{ folders: { id: string }[] }>(await request.get(`/api/v1/projects/${a.id}/folders/${a.rootFolderId}/contents`))).folders[0]!.id;
  const folder = await json<{ id: string }>(await request.post(`/api/v1/projects/${a.id}/folders`, { data: { parentId: root, name: `Ortak ${s}` } }));
  await uploadProjectFile(request, a.id, folder.id, `ortak-${s}.pdf`, Buffer.from("%PDF-1.4 ortak"), "application/pdf");

  // Off by default: the page says so.
  await json(await request.put("/api/v1/admin/privacy/connections/project_bridges", { data: { enabled: false } }));
  await page.goto(`/projects/${b.id}/bridges`);
  await expect(page.getByTestId("bridges-page")).toContainText("kapalı");
  await json(await request.put("/api/v1/admin/privacy/connections/project_bridges", { data: { enabled: true } }));
  try {
    await page.goto(`/projects/${a.id}/bridges`);
    const pageEl = page.getByTestId("bridges-page");
    await pageEl.getByLabel("Bu projeden", { exact: true }).selectOption({ label: await optionLabel(page, `Ortak ${s}`) });
    await pageEl.getByLabel("Hedef proje", { exact: true }).selectOption(b.id);
    await pageEl.getByRole("button", { name: "Paylaş" }).click();
    await expect(pageEl.getByRole("button", { name: new RegExp(`Ortak ${s} paylaşımını kaldır`) })).toBeVisible();

    await page.goto(`/projects/${b.id}/bridges`);
    const incoming = page.getByTestId("bridges-page").locator(".bridge-in").first();
    await expect(incoming).toContainText(`Ortak ${s}`);
    await expect(incoming).toContainText("Salt Okunur");
    await incoming.getByRole("button", { name: new RegExp(`Ortak ${s}`) }).click();
    await expect(incoming).toContainText(`ortak-${s}.pdf`);
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
  } finally {
    await request.put("/api/v1/admin/privacy/connections/project_bridges", { data: { enabled: false } });
  }
}

async function optionLabel(page: Page, contains: string): Promise<string> {
  const option = page.getByLabel("Bu projeden", { exact: true }).locator("option").filter({ hasText: contains }).first();
  await expect(option).toBeAttached();
  return (await option.textContent())!;
}
