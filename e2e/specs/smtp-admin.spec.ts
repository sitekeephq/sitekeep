/**
 * Yönetim → E-posta (SMTP): the administrator fills in the server, saves, the password is stored and is not shown
 * again (only "Değiştir"), and a test e-mail to a typed address shows the SMTP error when the server is not
 * reachable. The server is not restarted between the steps.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";

/** The control right after a label (the admin forms use plain label + control pairs). */
const field = (page: Page, label: string) => page.locator("label", { hasText: new RegExp(`^${label}$`) }).first().locator("xpath=following-sibling::*[1]");

test("SMTP settings are saved without showing the password again; the test e-mail shows the error", async ({ page, diagnostics }) => {
  void diagnostics;
  await page.goto("/administration?tab=smtp");
  await expect(page.getByRole("heading", { name: "E-posta (SMTP)", exact: true })).toBeVisible();
  await expect(page.getByText("Yapılandırılmamış", { exact: true })).toBeVisible();

  await field(page, "Sunucu").fill("127.0.0.1");
  await field(page, "Port").fill("1");
  await field(page, "Güvenlik").selectOption("none");
  await field(page, "Kimlik doğrulama").selectOption("password");
  await field(page, "Kullanıcı adı").fill("mailer");
  await page.locator('input[type="password"]').fill("e2e-smtp-secret-1");
  await field(page, "Gönderen adı").fill("SiteKeep E2E");
  await field(page, "Gönderen adresi").fill("sitekeep@example.test");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByText("Kaydedildi. Yeni ayarlar kullanımda.")).toBeVisible();
  await expect(page.getByText("Buradan ayarlı", { exact: true })).toBeVisible();

  // After a reload: stored, never shown.
  await page.reload();
  await expect(page.getByText("Bir parola kayıtlı; gösterilmez.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Değiştir", exact: true })).toBeVisible();
  expect(await page.content()).not.toContain("e2e-smtp-secret-1");
  const api = await page.request.get("/api/v1/admin/smtp");
  expect(await api.text()).not.toContain("e2e-smtp-secret-1");

  // Test e-mail to a typed address: nobody listens on port 1, the error is shown.
  await page.getByPlaceholder("ad@ornek.com").fill("kontrol@example.test");
  await page.getByRole("button", { name: "Test e-postası gönder", exact: true }).click();
  await expect(page.getByText(/Test e-postası gönderilemedi: .*(ECONNREFUSED|ECONNECTION|connect)/i)).toBeVisible({ timeout: 30_000 });
});
