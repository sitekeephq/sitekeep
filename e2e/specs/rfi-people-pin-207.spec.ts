import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { E2E_FIXTURES, uploadProjectFile } from "../support/seed-files";

needsModules("manage");

test("RFI from a sheet pin with a co-reviewer, a watcher and an attachment chosen at creation", async ({ page, request, diagnostics }) => {
  void diagnostics;
  test.setTimeout(90_000);
  const { project } = await runState();
  const stamp = Date.now().toString(36);
  const name = `e2e-rfi-${stamp}.pdf`;
  const { fileId } = await uploadProjectFile(request, project.id, project.rootFolderId, name, await readFile(path.join(E2E_FIXTURES, "tiny.pdf")), "application/pdf");
  const file = await (await request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json();
  const markup = await request.post(`/api/v1/projects/${project.id}/versions/${file.latest.id}/markups`, {
    data: { page: 1, published: true, shapes: [{ type: "rect", color: "#d92d20", width: 2, from: [20, 20], to: [80, 50] }] },
  });
  expect(markup.ok(), await markup.text()).toBe(true);
  const m = (await markup.json()) as { id: string };
  const members = (await (await request.get(`/api/v1/projects/${project.id}/members`)).json()) as { userId: string; name: string }[];
  expect(members.length).toBeGreaterThan(0);

  await page.goto(`/projects/${project.id}/view/${file.latest.id}?page=1&markup=${m.id}`);
  await page.getByRole("button", { name: "Bilgi talebi aç" }).click({ timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: /Yeni/ });
  await expect(dialog.getByTestId("sheet-pin-note")).toBeVisible();
  await dialog.locator("input").first().fill(`E2E RFI ${stamp}`);
  await dialog.locator("label", { hasText: /^Soru/ }).locator("xpath=following-sibling::textarea[1]").fill("Kolon ekseni doğru mu?");
  await dialog.getByRole("button", { name: members[0]!.name, exact: false }).first().click();
  await dialog.getByRole("button", { name: "Ek ekle" }).click();
  const picker = page.getByRole("dialog", { name: /Dosya/ });
  await picker.getByRole("row").filter({ hasText: name }).click();
  await picker.getByRole("button", { name: /Ekle|Seç|Tamam/ }).last().click();
  await expect(dialog.getByText(name)).toBeVisible();
  await dialog.getByRole("button", { name: "Kaydet" }).click();

  await expect(page).toHaveURL(/\/works\/[^?]+\?bolum=bilgi-talepleri/);
  await expect(page.getByRole("heading", { name: `E2E RFI ${stamp}` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Ortak inceleyenler ve izleyenler" })).toContainText(members[0]!.name);
  await expect(page.getByText(`Pafta işareti: ${name}`)).toBeVisible();
  const list = (await (await request.get(`/api/v1/projects/${project.id}/works?q=${stamp}`)).json()) as { id: string }[];
  const w = await (await request.get(`/api/v1/projects/${project.id}/works/${list[0]!.id}`)).json();
  expect(w.links.map((l: { kind: string }) => l.kind).sort()).toEqual(["file_version", "markup"]);
});
