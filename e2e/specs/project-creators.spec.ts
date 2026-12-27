/**
 * Project creators (docs/features/PROJECT_CREATORS.md): a system administrator allows a user to
 * create projects in Administration → Users; that user then sees "Yeni proje" on the home page,
 * creates a project (and administers it), and still has no way into the Administration screens.
 * The interface is Turkish. Core only.
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { E2E_BASE_URL, signedOutState } from "../support/signed-out";

const PASSWORD = "Mavi-Kule-Yapi-71";

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-posta adresi").fill(email);
  await page.getByLabel("Şifre", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Giriş yap" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("an administrator allows a user to create projects; the user creates one and cannot open Administration", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toUpperCase();
  const email = `e2e-creator-${s.toLowerCase()}@7d-cde.localhost`;
  const name = `Musteri Kisi ${s}`;
  const created = await request.post("/api/v1/users", { data: { email, name, password: PASSWORD } });
  expect(created.ok(), await created.text()).toBe(true);

  // Without the right: no "Yeni proje".
  const userContext = await browser.newContext({ baseURL: E2E_BASE_URL, storageState: signedOutState(E2E_BASE_URL) });
  const userPage = await userContext.newPage();
  await signIn(userPage, email);
  await expect(userPage.getByRole("heading", { name: "Projeler" }).first()).toBeVisible();
  await expect(userPage.getByRole("button", { name: "Yeni proje" })).toHaveCount(0);

  // The administrator gives the right on the Users tab.
  await page.goto("/administration");
  await page.getByLabel("Ad veya e-posta ara").fill(email);
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Proje Oluşturmaya İzin Ver", exact: true }).click();
  await expect(row.getByTestId("project-creator-badge")).toHaveText("Proje Oluşturucu");
  await expect(row.getByRole("button", { name: "Proje Oluşturma İznini Kaldır", exact: true })).toBeVisible();
  await page.getByLabel("Süzgeç").selectOption("projectCreator");
  await expect(page.getByRole("row").filter({ hasText: email })).toHaveCount(1);

  // The user (after a reload, the right is on /auth/me) sees "Yeni proje"; restoring a project
  // package stays with system administrators.
  await userPage.reload();
  const newProject = userPage.getByRole("button", { name: "Yeni proje" });
  await expect(newProject).toBeVisible();
  await expect(userPage.getByRole("button", { name: "Projeyi Geri Yükle" })).toHaveCount(0);

  // Still no Administration: not in the account menu, the route goes home, the API refuses.
  await userPage.locator("button.topbar-account").click();
  await expect(userPage.getByRole("menuitem", { name: "Sistem yönetimi" })).toHaveCount(0);
  await userPage.keyboard.press("Escape");
  await userPage.goto("/administration");
  await expect(userPage).toHaveURL(/\/home$/);
  expect((await userPage.request.get("/api/v1/admin/projects")).status()).toBe(403);
  expect((await userPage.request.patch(`/api/v1/users/${((await created.json()) as { id: string }).id}`, { data: { isAdmin: true } })).status()).toBe(403);

  // Quick create: the user lands in the new project as its administrator.
  await newProject.click();
  const dialog = userPage.getByRole("dialog", { name: "Yeni Proje" });
  await dialog.getByTestId("new-project-quick").click();
  await dialog.getByLabel("Şablon").selectOption("iso19650-temel");
  await dialog.getByLabel("Proje adı").fill(`Musteri Projesi ${s}`);
  await dialog.getByLabel("Proje kodu").fill(`PC${s}`);
  await dialog.getByRole("button", { name: "Projeyi Oluştur" }).click();
  await expect(userPage).toHaveURL(/\/projects\/[0-9a-f-]+\/files/);
  await expect(userPage.getByText("Proje yöneticisi", { exact: true }).first()).toBeVisible();
  const projectId = userPage.url().match(/\/projects\/([0-9a-f-]{36})/)![1]!;
  const project = await userPage.request.get(`/api/v1/projects/${projectId}`);
  expect(((await project.json()) as { isProjectAdmin: boolean }).isProjectAdmin).toBe(true);
  await userContext.close();
});
