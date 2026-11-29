/**
 * #207 leftover of the folder upload (#237): title-block name suggestions for PDFs in a picked folder.
 * Two sub-folders hold a "plan.pdf" each; each gets its own suggestion (keyed by its path, not its
 * name) and is stored under the suggested name in its own sub-folder.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { test, expect, runState } from "../support/fixtures";

const STANDARD = {
  delimiter: "-",
  fields: [
    { name: "Proje", type: "list", values: [{ code: "ZAVM", description: "Zirve Ankara Veri Merkezi" }] },
    { name: "Firma", type: "list", values: [{ code: "CNS", description: "CNS" }] },
    { name: "Hacim", type: "list", values: [{ code: "ZZ" }] },
    { name: "Rol", type: "list", values: [{ code: "S" }, { code: "A" }] },
    { name: "Kat", type: "list", values: [{ code: "B1" }] },
    { name: "Alt Disiplin", type: "number", digits: 4 },
    { name: "Tip", type: "list", values: [{ code: "DR" }] },
    { name: "Aşama", type: "list", values: [{ code: "SD" }] },
    { name: "Numara", type: "number", digits: 4 },
  ],
};

async function drawing(code: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1190, 842]);
  const put = (text: string, x: number, y: number, size = 8) => page.drawText(text, { x, y, size, font });
  put("ZEMIN KAT PLANI", 80, 780, 18);
  put("PROJE", 860, 230, 6);
  put("ZIRVE ANKARA VERI MERKEZI", 860, 218, 9);
  put("PAFTA ADI", 860, 196, 6);
  put("ZEMIN KAT PLANI", 860, 184, 10);
  put(`Çizim No: ${code}`, 860, 140, 7);
  put("REV", 1000, 100, 6);
  put("P01", 1000, 88, 10);
  return Buffer.from(await doc.save());
}

test("folder upload: title-block suggestions per file path, applied in their own sub-folders", async ({ page }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const std = await page.request.post(`${api}/naming-standards`, { data: { name: `Kodlama ${run}`, ...STANDARD } });
  expect(std.ok(), await std.text()).toBe(true);
  const target = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Antet ${run}` } })).json()) as { id: string }).id;
  expect((await page.request.patch(`${api}/folders/${target}`, { data: { namingStandardId: ((await std.json()) as { id: string }).id } })).ok()).toBe(true);

  const codeA = "ZAVM-CNS-ZZ-A-B1-0204-DR-SD-0012";
  const codeS = "ZAVM-CNS-ZZ-S-B1-0204-DR-SD-0013";
  const root = mkdtempSync(path.join(os.tmpdir(), "sk-sug-"));
  const pack = path.join(root, `Teslim-${run}`);
  mkdirSync(path.join(pack, "Mimari"), { recursive: true });
  mkdirSync(path.join(pack, "Statik"), { recursive: true });
  writeFileSync(path.join(pack, "Mimari", "plan.pdf"), await drawing(codeA));
  writeFileSync(path.join(pack, "Statik", "plan.pdf"), await drawing(codeS));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${target}`);
  await page.getByTestId("upload-button").click();
  await page.getByTestId("upload-folder-input").setInputFiles(pack);
  const dialog = page.getByRole("dialog", { name: /Yükle/ });
  await expect(dialog.getByTestId("upload-row")).toHaveCount(2);
  await expect(dialog.getByText(/2 dosya için standarda uygun yeni ad bulundu/)).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText(`${codeA}.pdf`);
  await expect(dialog).toContainText(`${codeS}.pdf`);
  await dialog.getByRole("button", { name: "Tümüne Uygula" }).click();
  await dialog.getByRole("button", { name: "2 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V1" })).toHaveCount(2);

  type Contents = { folders: { id: string; name: string }[]; files: { name: string }[] };
  const contentsOf = async (id: string) => (await (await page.request.get(`${api}/folders/${id}/contents`)).json()) as Contents;
  const pkg = (await contentsOf(target)).folders.find((f) => f.name === `Teslim-${run}`)!.id;
  const sub = async (name: string) => (await contentsOf(pkg)).folders.find((f) => f.name === name)!.id;
  expect((await contentsOf(await sub("Mimari"))).files.map((f) => f.name)).toEqual([`${codeA}.pdf`]);
  expect((await contentsOf(await sub("Statik"))).files.map((f) => f.name)).toEqual([`${codeS}.pdf`]);
});
