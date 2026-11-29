/**
 * Help and keyboard (#207 §4, §8, §9): `?` lists the shortcuts, `N` opens the page's new record, `G` + a
 * letter changes page, the help panel explains the page and starts its tour, field hints, Esc closes.
 */
import { expect, runState, test } from "../support/fixtures";

test("keyboard shortcuts: ? list, N new issue, G then D, Esc closes and gives focus back", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  await expect(page.getByRole("button", { name: "+ Yeni Sorun", exact: true })).toBeVisible();

  await page.keyboard.press("?");
  const list = page.getByRole("dialog", { name: "Klavye Kısayolları" });
  await expect(list).toBeVisible();
  await expect(list.getByTestId("shortcuts-list")).toContainText("Sayfada yeni kayıt");
  await expect(list).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  await page.keyboard.press("n");
  const create = page.getByRole("dialog", { name: "Yeni Sorun" });
  await expect(create).toBeVisible();
  // Typing in a field never triggers a shortcut.
  await create.getByLabel("Başlık").pressSequentially("n?g");
  await expect(create.getByLabel("Başlık")).toHaveValue("n?g");
  await expect(list).toHaveCount(0);
  // Field hint: the explanation under the label on a click.
  await create.getByRole("button", { name: "İpucu" }).first().click();
  await expect(create.getByText(/Ne kadar acil olduğu/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(create).toHaveCount(0);

  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/files`));
});

test("help panel: page text, glossary, page tour, Esc", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  await page.getByTestId("help-open").click();
  const panel = page.getByTestId("help-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Sorunlar" })).toBeVisible();
  await panel.getByText("Terimler: İş, Kayıt, Görev…").click();
  await expect(panel.getByText("Görev", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await page.getByTestId("help-open").click();
  await panel.getByRole("button", { name: "Sayfa turunu başlat" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("page-tour")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("page-tour")).toHaveCount(0);

  await page.getByTestId("help-open").click();
  await panel.getByRole("button", { name: "Klavye kısayolları" }).click();
  await expect(page.getByRole("dialog", { name: "Klavye Kısayolları" })).toBeVisible();
});
