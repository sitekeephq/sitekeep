import { test, expect, runState } from "../support/fixtures";
import { ADMIN_EMAIL, ADMIN_PASSWORD } from "../support/global-setup";

/**
 * Interface languages (docs/architecture/i18n.md): English by default, the top bar menu switches,
 * the choice survives a reload and follows the user's profile. The other specs run in Turkish.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test("English by default, switches to Turkish from the top bar and remembers it", async ({ page, allowApiFailure }) => {
  allowApiFailure(401, "/api/v1/auth/me");
  const { project } = await runState();

  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { name: "Sign In to Your Account" })).toBeVisible();
  await page.getByPlaceholder("first.last@company.com").fill(ADMIN_EMAIL);
  await page.getByPlaceholder("Enter your password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();

  // The admin's profile says Turkish (global setup): it wins after sign-in.
  await expect(page.locator("html")).toHaveAttribute("lang", "tr");

  // Texts the server writes in the request's language change with the switch, without a reload
  // (#289): the default role names and the built-in work types.
  await page.goto(`/projects/${project.id}/settings?sekme=roller`);
  const main = page.locator("main");
  await expect(main.getByText("Görüntüleyici", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: /^Dil: Türkçe$/ }).click();
  await page.getByRole("menuitemradio", { name: /English/ }).click();
  await expect(main.getByText("Viewer", { exact: true }).first()).toBeVisible();
  await expect(main.getByText("Görüntüleyici", { exact: true })).toHaveCount(0);
  // Work Types is an advanced tab: opened by its address (in English now), then switched back.
  await page.goto(`/projects/${project.id}/settings?sekme=is-tipleri`);
  const actionType = main.getByRole("row").filter({ hasText: "aksiyon" }).first();
  await expect(actionType).toContainText("Action");
  await page.getByRole("button", { name: "Language: English" }).click();
  await page.getByRole("menuitemradio", { name: /Türkçe/ }).click();
  await expect(actionType).toContainText("Eylem");
  await expect(actionType).not.toContainText("Action");
  // The Bugün summary (written by the server in the request's language) follows as well.
  await page.goto(`/projects/${project.id}/today`);
  const summary = page.locator(".today-summary");
  await expect(summary).toContainText(/Size düşen|Size bekleyen/);
  await page.getByRole("button", { name: /^Dil: Türkçe$/ }).click();
  await page.getByRole("menuitemradio", { name: /English/ }).click();
  await expect(summary).toContainText(/You have|Nothing is waiting/);
  await expect(summary).not.toContainText(/Size düşen|Size bekleyen/);
  await page.getByRole("button", { name: "Language: English" }).click();
  await page.getByRole("menuitemradio", { name: /Türkçe/ }).click();
  await expect(summary).toContainText(/Size düşen|Size bekleyen/);

  await page.goto(`/projects/${project.id}/files`);
  const menu = page.getByRole("button", { name: /^Dil: Türkçe$/ });
  await menu.click();
  await page.getByRole("menuitemradio", { name: /English/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("link", { name: "My Tasks" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Language: English" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("link", { name: "My Tasks" })).toBeVisible();

  // Sign out and in again: the profile keeps the choice (QA 1.0.1). Requests of the files page that are
  // still in flight when the session ends answer 401; that is the sign-out, not an error.
  // (Pages load on demand since #206, so the project and the shell's status may still be in flight too.)
  allowApiFailure(401, new RegExp(`^/api/v1/projects/${project.id}(/|$)`));
  allowApiFailure(401, "/api/v1/admin/privacy/status");
  allowApiFailure(401, "/api/v1/me/documents-view");
  await page.locator("button.topbar-account").click();
  await page.getByRole("menuitem", { name: "Sign Out" }).click();
  await expect(page.getByRole("heading", { name: "Sign In to Your Account" })).toBeVisible();
  await page.getByPlaceholder("first.last@company.com").fill(ADMIN_EMAIL);
  await page.getByPlaceholder("Enter your password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByRole("link", { name: "My Tasks" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  // Back to Turkish for the specs that follow (same admin profile).
  await page.getByRole("button", { name: "Language: English" }).click();
  await page.getByRole("menuitemradio", { name: /Türkçe/ }).click();
  await expect(page.getByRole("link", { name: "Görevlerim" })).toBeVisible();
  // The choice is saved in the background (#289): wait for the profile, not the first read.
  await expect
    .poll(async () => (await page.evaluate(async () => (await fetch("/api/v1/me/prefs")).json())).language)
    .toBe("tr");
});

test("a first visit follows the browser's language; a choice from the menu wins over it", async ({ browser }) => {
  const share = "/share#sitekeep_share_not-a-real-token";
  const turkish = await browser.newContext({ locale: "tr-TR", storageState: { cookies: [], origins: [] } });
  const tr = await turkish.newPage();
  await tr.goto("/login");
  await expect(tr.locator("html")).toHaveAttribute("lang", "tr");
  await tr.goto(share);
  await expect(tr.locator("html")).toHaveAttribute("lang", "tr");
  await expect(tr.getByRole("button", { name: /^Dil: Türkçe$/ })).toBeVisible();
  await tr.getByRole("button", { name: /^Dil: Türkçe$/ }).click();
  await tr.getByRole("menuitemradio", { name: /English/ }).click();
  await tr.reload();
  await expect(tr.locator("html")).toHaveAttribute("lang", "en");
  await turkish.close();

  const german = await browser.newContext({ locale: "de-DE", storageState: { cookies: [], origins: [] } });
  const de = await german.newPage();
  await de.goto(share);
  await expect(de.locator("html")).toHaveAttribute("lang", "en");
  await german.close();
});
