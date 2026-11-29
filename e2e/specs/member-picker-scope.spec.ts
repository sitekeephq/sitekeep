/**
 * Add Member picker scope (#206 §0): a project administrator sees only people of their own company
 * in Project Settings → Members → Add Member, not every account on the server; anyone else is added
 * by the exact e-mail address. The system administrator can widen the scope (Administration → Users).
 * Turkish interface. Core only: passes with and without Enterprise modules.
 */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";
import { E2E_BASE_URL, signedOutState } from "../support/signed-out";

async function ok<T>(response: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }, action: string): Promise<T> {
  if (!response.ok()) throw new Error(`${action} failed (${response.status()}): ${await response.text()}`);
  return response.json();
}

test("member picker: a project administrator picks only from their company; others by e-mail", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toLowerCase();
  const PW = "Mp-Kullanici-2026";
  const a = await ok<{ id: string }>(await request.post("/api/v1/companies", { data: { name: `MP Alfa ${s}` } }), "company A");
  const b = await ok<{ id: string }>(await request.post("/api/v1/companies", { data: { name: `MP Beta ${s}` } }), "company B");
  const project = await ok<{ id: string }>(await request.post("/api/v1/projects", { data: { code: `MP${s.toUpperCase()}`, name: `Seçici ${s}` } }), "project");
  const user = async (name: string, company: string) =>
    ok(
      await request.post("/api/v1/users", { data: { email: `${name.toLowerCase()}-${s}@7d-cde.localhost`, name: `${name} ${s}`, password: PW, companyId: company } }),
      name,
    );
  await user("Pm", a.id);
  await user("Ayse", a.id);
  await user("Berk", b.id);
  const pmEmail = `pm-${s}@7d-cde.localhost`;
  const berkEmail = `berk-${s}@7d-cde.localhost`;
  await ok(await request.post(`/api/v1/projects/${project.id}/members`, { data: { email: pmEmail, isProjectAdmin: true } }), "pm");

  const context = await browser.newContext({ storageState: signedOutState(E2E_BASE_URL) });
  try {
    await ok(await context.request.post("/api/v1/auth/login", { data: { email: pmEmail, password: PW } }), "pm sign-in");
    const page = await context.newPage();
    // A first sign-in starts the product tour on Bugün: skip it, then open the members tab.
    await page.goto(`/projects/${project.id}/today`);
    const skip = page.getByRole("button", { name: "Atla", exact: true });
    await expect(skip).toBeVisible({ timeout: 15_000 });
    await skip.click();
    await expect(skip).toHaveCount(0);
    await page.goto(`/projects/${project.id}/settings?sekme=uyeler`);
    const picker = page.getByTestId("member-picker");
    await expect(picker).toHaveAttribute("data-scope", "company");
    const select = picker.getByRole("combobox", { name: "Kullanıcı Seçin…" });
    await expect(select.locator("option", { hasText: `Ayse ${s}` })).toHaveCount(1);
    await expect(select.locator("option", { hasText: `Berk ${s}` })).toHaveCount(0);
    await expect(select.locator("option", { hasText: "@7d-cde.localhost" })).toHaveCount(1); // Ayşe only
    await expect(page.getByText("Listede firmanızdaki kişiler var.")).toBeVisible();

    // Berk (another company) by the exact e-mail address.
    await page.getByTestId("member-add-email").fill(berkEmail);
    await picker.getByRole("button", { name: "Ekle", exact: true }).click();
    await expect(page.getByRole("row", { name: new RegExp(`Berk ${s}`) })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("administration: the member picker scope is set by the system administrator", async ({ page, request }) => {
  await page.goto("/administration?tab=users");
  const scope = page.getByTestId("member-picker-scope");
  await expect(scope).toHaveValue("company");
  await scope.selectOption("projects");
  await expect.poll(async () => ((await (await request.get("/api/v1/admin/invitations")).json()) as { memberPickerScope: string }).memberPickerScope).toBe("projects");
  await scope.selectOption("company");
  await expect.poll(async () => ((await (await request.get("/api/v1/admin/invitations")).json()) as { memberPickerScope: string }).memberPickerScope).toBe("company");
});
