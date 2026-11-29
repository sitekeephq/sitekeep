import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/** WebDAV view (#207 P3, #307): off by default, switched in the Privacy Centre, PROPFIND answers, off again; saving is a second switch, off. */
export async function webdavFlow(page: Page) {
  await page.goto("/administration");
  await page.getByRole("button", { name: "Gizlilik Merkezi", exact: true }).click();
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections" && r.request().method() === "GET");
  await page.getByRole("button", { name: "Dış Bağlantılar", exact: true }).click();
  expect((await loaded).ok()).toBe(true);
  const row = page.getByRole("row").filter({ has: page.getByText("Masaüstü Görünümü (WebDAV)", { exact: true }) });
  const box = row.getByRole("checkbox");
  await expect(box).not.toBeChecked();
  const writeRow = page.getByRole("row").filter({ has: page.getByText("Masaüstü Görünümü: Kaydetme (WebDAV yazma)", { exact: true }) });
  await expect(writeRow.getByRole("checkbox")).not.toBeChecked();
  const propfind = () => page.request.fetch("/api/v1/dav/", { method: "PROPFIND", headers: { depth: "1" } });
  expect((await propfind()).status()).toBe(404);
  const on = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections/webdav" && r.request().method() === "PUT");
  await box.click();
  expect((await on).ok()).toBe(true);
  const listing = await propfind();
  expect(listing.status()).toBe(207);
  expect(await listing.text()).toContain("<D:multistatus");
  const off = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections/webdav" && r.request().method() === "PUT");
  await box.click();
  expect((await off).ok()).toBe(true);
  expect((await propfind()).status()).toBe(404);
}
