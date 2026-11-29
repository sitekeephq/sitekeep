import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * Data Connector (#207 P3), shared by the desktop and the iPhone spec: off by default, switched on in
 * Gizlilik Merkezi → Dış Bağlantılar, the feed answers, switched off again it is gone.
 */
export async function odataFlow(page: Page) {
  await page.goto("/administration");
  await page.getByRole("button", { name: "Gizlilik Merkezi", exact: true }).click();
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections" && r.request().method() === "GET");
  await page.getByRole("button", { name: "Dış Bağlantılar", exact: true }).click();
  expect((await loaded).ok()).toBe(true);
  const row = page.getByRole("row").filter({ has: page.getByText("Veri Bağlayıcı (OData, Power BI ve Excel)", { exact: true }) });
  await expect(row).toContainText("Salt okunur");
  const box = row.getByRole("checkbox");
  await expect(box).not.toBeChecked();
  expect((await page.request.get("/api/v1/odata")).status()).toBe(404);

  const on = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections/odata" && r.request().method() === "PUT");
  await box.click();
  expect((await on).ok()).toBe(true);
  await expect(box).toBeChecked();
  const feed = await page.request.get("/api/v1/odata/Projects?$top=1");
  expect(feed.status()).toBe(200);
  expect(feed.headers()["odata-version"]).toBe("4.0");

  const off = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/privacy/connections/odata" && r.request().method() === "PUT");
  await box.click();
  expect((await off).ok()).toBe(true);
  expect((await page.request.get("/api/v1/odata")).status()).toBe(404);
}
