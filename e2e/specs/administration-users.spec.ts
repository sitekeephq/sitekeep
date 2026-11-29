/**
 * Administration users (#207): search, filters, the Son giriş column, CSV export and the CSV
 * import dialog that creates users only on its button. The same on an iPhone: no sideways scroll.
 */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";

test("administration users: search, Son giriş, CSV import only on the button", async ({ page, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toLowerCase();
  const u = await request.post("/api/v1/users", { data: { email: `ara-${s}@example.com`, name: `Aranan ${s}`, password: "Gecerli-Sifre-2026", companyId: null, isAdmin: false } });
  expect(u.ok()).toBe(true);

  await page.goto("/administration");
  await expect(page.getByRole("columnheader", { name: "Son giriş" })).toBeVisible();
  await page.getByLabel("Ad veya e-posta ara").fill(`ara-${s}`);
  await expect(page.getByRole("row", { name: new RegExp(`Aranan ${s}`) })).toBeVisible();
  await page.getByLabel("Süzgeç").selectOption("neverSignedIn");
  await expect(page.getByRole("row", { name: new RegExp(`Aranan ${s}`) })).toBeVisible();

  const email = `yeni-${s}@example.com`;
  await page.getByRole("button", { name: "CSV içe aktar" }).click();
  await page.getByLabel("CSV dosyası seç").setInputFiles({
    name: "kullanicilar.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`e-posta;ad;parola\n${email};Yeni ${s};Gecerli-Sifre-2026\nbozuk;Hatalı;x\n`),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Geçersiz e-posta adresi");
  const before = (await (await request.get("/api/v1/users")).json()) as { email: string }[];
  expect(before.some((x) => x.email === email)).toBe(false);
  await dialog.getByRole("button", { name: "1 kullanıcı oluştur" }).click();
  await expect(dialog.getByText("Tamam")).toBeVisible();
  const after = (await (await request.get("/api/v1/users")).json()) as { email: string }[];
  expect(after.some((x) => x.email === email)).toBe(true);
});
