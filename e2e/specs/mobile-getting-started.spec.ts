/**
 * Empty screens show the way (#207 §2): the five-step "Başlangıç" list on a new project's Bugün page,
 * empty lists with a next step, and the role order of "Bana Düşenler" (#207 §6).
 */
import { expect, test } from "../support/fixtures";

async function ok<T>(r: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }, action: string): Promise<T> {
  if (!r.ok()) throw new Error(`${action}: ${r.status()} ${await r.text()}`);
  return r.json();
}

test("iPhone new project: Başlangıç list, empty issues and folder with next steps, Bugün order", async ({ page }) => {
  const code = `GS${Date.now().toString(36).slice(-5).toUpperCase()}`;
  const project = await ok<{ id: string }>(await page.request.post("/api/v1/projects", { data: { code, name: `Başlangıç ${code}` } }), "project");
  await page.goto(`/projects/${project.id}/today`);

  const list = page.getByTestId("getting-started");
  await expect(list).toBeVisible();
  await expect(list).toContainText("0 / 5 tamam");
  for (const step of ["Üyeleri ekleyin", "Klasör yapısını kurun", "İsimlendirmeyi ayarlayın", "İlk dosyayı yükleyin", "İlk incelemeyi başlatın"])
    await expect(list.getByText(step)).toBeVisible();
  await list.getByRole("link", { name: "Üye Ekle" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/settings\\?sekme=uyeler`));

  // Bugün: the order of "Bana Düşenler" can be changed and is remembered.
  await page.goto(`/projects/${project.id}/today`);
  await page.getByTestId("today-focus").selectOption("field");
  await page.reload();
  await expect(page.getByTestId("today-focus")).toHaveValue("field");

  // Hidden on request, remembered.
  await page.getByTestId("getting-started").getByRole("button", { name: "Gizle" }).click();
  await expect(page.getByTestId("getting-started")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("today-focus")).toBeVisible();
  await expect(page.getByTestId("getting-started")).toHaveCount(0);

  // Empty issues: the next step opens the new issue dialog.
  await page.goto(`/projects/${project.id}/issues`);
  await page.locator('[data-testid="empty-new-issue"]:visible').click();
  await expect(page.getByRole("dialog", { name: "Yeni Sorun" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Empty folder (a new project's state folders are empty): "Dosya Yükle" and "Klasör Oluştur".
  const { rootFolderId } = await ok<{ rootFolderId: string }>(await page.request.get(`/api/v1/projects/${project.id}`), "project");
  const root = await ok<{ folders: { id: string }[] }>(await page.request.get(`/api/v1/projects/${project.id}/folders/${rootFolderId}/contents`), "root");
  await page.goto(`/projects/${project.id}/files/${root.folders[0].id}`);
  const empty = page.locator('[data-testid="empty-state"]:visible');
  await expect(empty.getByRole("button", { name: "Dosya Yükle" })).toBeVisible();
  await empty.getByRole("button", { name: "Klasör Oluştur" }).click();
  await expect(page.getByRole("dialog", { name: "Yeni Klasör" })).toBeVisible();
});
