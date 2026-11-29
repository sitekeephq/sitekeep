/** Proje Ayarları → Sorun Alanları (#207): define custom issue fields and use them on a new issue. */
import { randomUUID } from "node:crypto";
import { expect, test } from "../support/fixtures";

test("Sorun Alanları: add a list, a required text and a checkbox field, then fill them on a new issue", async ({ page, request }) => {
  test.setTimeout(90_000);
  const code = `SA${randomUUID().slice(0, 5).toUpperCase()}`;
  const project = (await (await request.post("/api/v1/projects", { data: { code, name: `Sorun alanları ${code}` } })).json()) as { id: string };

  await page.goto(`/projects/${project.id}/settings?sekme=sorun-alanlari`);
  const card = page.getByTestId("issue-field-settings");
  await expect(card.getByRole("heading", { name: "Sorun Alanları" })).toBeVisible();
  await expect(card.getByText("Henüz özel alan yok. İlk alanı ekleyin.")).toBeVisible();

  const rows = card.getByTestId("issue-field-row");
  await card.getByTestId("issue-field-add").click();
  await rows.nth(0).getByLabel("Alan Adı").fill("Blok");
  await rows.nth(0).getByLabel("Tür").selectOption("list");
  await rows.nth(0).getByLabel("Seçenekler (her satıra bir seçenek)").fill("A Blok\nB Blok");
  await card.getByTestId("issue-field-add").click();
  await rows.nth(1).getByLabel("Alan Adı").fill("Kat");
  await rows.nth(1).getByText("Zorunlu").click();
  await card.getByTestId("issue-field-add").click();
  await rows.nth(2).getByLabel("Alan Adı").fill("Acil");
  await rows.nth(2).getByLabel("Tür").selectOption("checkbox");
  await card.getByTestId("issue-field-save").click();
  await expect(card.getByText("Sorun alanları kaydedildi.")).toBeVisible();

  // Order: move "Acil" above "Kat".
  await card.getByRole("button", { name: "Acil yukarı" }).click();
  await card.getByTestId("issue-field-save").click();
  await expect(card.getByText("Sorun alanları kaydedildi.")).toBeVisible();
  const saved = (await (await request.get(`/api/v1/projects/${project.id}/issue-fields`)).json()) as { fields: { name: string }[] };
  expect(saved.fields.map((f) => f.name)).toEqual(["Blok", "Acil", "Kat"]);

  // The new-issue dialog shows them; the required one is needed.
  await page.goto(`/projects/${project.id}/issues`);
  await page.getByRole("button", { name: "+ Yeni Sorun", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Başlık").fill("Alanlı sorun");
  await dialog.getByLabel("Blok").selectOption("B Blok");
  await dialog.getByLabel("Acil").check();
  await dialog.getByLabel("Kat").fill("3");
  await dialog.getByRole("button", { name: "Oluştur" }).click();
  await expect(page).toHaveURL(/\/issues\/[0-9a-f-]+/);
  const id = page.url().split("/issues/")[1]!.split("?")[0]!;
  const issue = (await (await request.get(`/api/v1/projects/${project.id}/issues/${id}`)).json()) as { customFields: Record<string, unknown> };
  expect(issue.customFields).toEqual({ Blok: "B Blok", Acil: true, Kat: "3" });

  // A field in use cannot be removed: it shows how many issues use it.
  await page.goto(`/projects/${project.id}/settings?sekme=sorun-alanlari`);
  await expect(rows.nth(0).getByText("1 sorunda değeri var.")).toBeVisible();
  await expect(rows.nth(0).getByRole("button", { name: "Kaldır" })).toBeDisabled();
});
