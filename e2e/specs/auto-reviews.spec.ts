/**
 * #213: a folder's "no naming standard" mode (Folder Settings) and an automatic review rule
 * (Project Settings → Otomatik İnceleme Kuralları) that starts a review when a file is uploaded.
 * Core only. The server runs with a 2 s batch window (support/launch.mjs).
 */
import type { APIResponse } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

async function json<T>(response: APIResponse, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

test("a folder set to 'no naming standard' cuts the inherited standard", async ({ page, diagnostics }) => {
  void diagnostics;
  const { project } = await runState();
  const api = page.request;
  const stamp = Date.now().toString(36);
  const P = `/api/v1/projects/${project.id}`;
  const std = await json<{ id: string }>(
    await api.post(`${P}/naming-standards`, {
      data: { name: `E2E-NM-${stamp}`, delimiter: "-", fields: [{ name: "Disiplin", type: "list", values: [{ code: "ARC" }] }, { name: "No", type: "number", digits: 3 }] },
    }),
    "naming standard",
  );
  const parent = await json<{ id: string }>(await api.post(`${P}/folders`, { data: { parentId: project.rootFolderId, name: `E2E Standart ${stamp}` } }), "parent folder");
  await json(await api.patch(`${P}/folders/${parent.id}`, { data: { namingStandardId: std.id } }), "parent standard");
  const child = await json<{ id: string }>(await api.post(`${P}/folders`, { data: { parentId: parent.id, name: "00_GNL" } }), "child folder");
  const before = await json<{ standard: string | null }>(await api.post(`${P}/naming/validate`, { data: { folderId: child.id, names: ["serbest.pdf"] } }), "validate");
  expect(before.standard).toBe(`E2E-NM-${stamp}`);

  await page.goto(`/projects/${project.id}/files/${child.id}`);
  await page.getByRole("button", { name: "Diğer" }).click();
  await page.getByRole("menuitem", { name: "Klasör Ayarları" }).click();
  const dialog = page.getByRole("dialog", { name: "Klasör Ayarları" });
  const naming = dialog.getByRole("combobox", { name: /İsimlendirme Standardı/ });
  await expect(naming).toHaveValue("__inherit");
  await naming.selectOption({ label: "İsimlendirme Standardı Yok (devralınmaz, kapsayıcı standardı da uygulanmaz)" });
  await expect(dialog.getByText(/adlar denetlenmez/)).toBeVisible();
  await dialog.getByRole("button", { name: "Kaydet" }).click();
  await expect(dialog).toBeHidden();

  const folder = await json<{ namingMode: string }>(await api.get(`${P}/folders/${child.id}`), "folder");
  expect(folder.namingMode).toBe("none");
  const after = await json<{ standard: string | null; results: { ok: boolean }[] }>(
    await api.post(`${P}/naming/validate`, { data: { folderId: child.id, names: ["serbest.pdf"] } }),
    "validate",
  );
  expect(after.standard).toBeNull();
  expect(after.results[0]!.ok).toBe(true);
});

test("an automatic review rule starts a review when a file is uploaded into its folder", async ({ page, diagnostics }) => {
  void diagnostics;
  test.setTimeout(90_000);
  const { project } = await runState();
  const api = page.request;
  const stamp = Date.now().toString(36);
  const P = `/api/v1/projects/${project.id}`;
  const me = await json<{ id: string }>(await api.get("/api/v1/auth/me"), "me");
  const folderName = `E2E Shared for Review ${stamp}`;
  const folder = await json<{ id: string }>(await api.post(`${P}/folders`, { data: { parentId: project.rootFolderId, name: folderName } }), "folder");
  const templateName = `E2E Oto ${stamp}`;
  await json(
    await api.post(`${P}/workflow-templates`, {
      data: { kind: "review", name: templateName, steps: [{ name: "Onay", assignees: [{ type: "user", id: me.id }], rule: "any", days: 3, outcomes: ["approved", "rejected"] }] },
    }),
    "template",
  );

  await page.goto(`/projects/${project.id}/settings?sekme=otomatik-inceleme`);
  const rules = page.getByTestId("auto-review-rules");
  await expect(rules).toBeVisible();
  await rules.getByRole("button", { name: "Kural Ekle" }).click();
  const editor = page.getByRole("dialog", { name: "Kural Ekle" });
  const ruleName = `GLM-E2E ${stamp} Onay Tetikleyici`;
  await editor.getByLabel("Kural Adı").fill(ruleName);
  await editor.getByLabel("İnceleme Şablonu").selectOption({ label: templateName });
  await editor.getByLabel("İnceleme Başlığı").fill(`E2E ${stamp} Onay - Otomatik`);
  await editor.getByRole("textbox", { name: /Proje kökünden yoluna göre/ }).fill(`**/${folderName}`);
  await editor.getByRole("button", { name: "Bul" }).click();
  await expect(editor.getByText("1 klasör eşleşti.")).toBeVisible();
  await editor.getByRole("button", { name: "1 Klasörü Ekle" }).click();
  await expect(editor.getByTestId("auto-review-folders")).toContainText(folderName);
  await editor.getByRole("button", { name: "Kaydet" }).click();
  await expect(editor).toBeHidden();
  const card = rules.getByTestId("auto-review-rule").filter({ hasText: ruleName });
  await expect(card).toBeVisible();
  await expect(card).toContainText(templateName);

  // Two files uploaded together: one review.
  for (const name of [`e2e-oto-${stamp}-1.txt`, `e2e-oto-${stamp}-2.txt`])
    await json(
      await api.post(`${P}/folders/${folder.id}/files`, { multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name) } } }),
      "upload",
    );
  const title = `E2E ${stamp} Onay - Otomatik`;
  await expect
    .poll(async () => {
      const list = await json<{ name: string; fileCount?: number }[]>(await api.get(`${P}/reviews`), "reviews");
      return list.filter((r) => r.name === title).map((r) => r.fileCount ?? 0);
    }, { timeout: 45_000, intervals: [1000] })
    .toEqual([2]);

  await page.goto(`/projects/${project.id}/reviews`);
  await expect(page.getByRole("row").filter({ hasText: title })).toBeVisible();
  await page.goto(`/projects/${project.id}/settings?sekme=otomatik-inceleme`);
  await expect(rules.getByTestId("auto-review-rule").filter({ hasText: ruleName })).toContainText("inceleme başladı");
});
