/**
 * #207 folder upload and the pre-upload preview: a picked folder keeps its structure (the new folders are created),
 * a dropped folder (webkitGetAsEntry) does too, and the preview table shows the naming check, the next version and
 * the required attributes with the fix typed in place before anything is stored.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect, runState } from "../support/fixtures";

type Contents = { folders: { id: string; name: string }[]; files: { name: string; currentVersion: number; attributes: Record<string, string> }[] };

test("a picked and a dropped folder keep their structure; the preview lets names and attributes be fixed in place", async ({ page }) => {
  test.setTimeout(150_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const contentsOf = async (id: string) => (await (await page.request.get(`${api}/folders/${id}/contents`)).json()) as Contents;
  const mk = async (parentId: string, name: string) => ((await (await page.request.post(`${api}/folders`, { data: { parentId, name } })).json()) as { id: string }).id;
  const sub = async (parentId: string, name: string) => (await contentsOf(parentId)).folders.find((f) => f.name === name)!.id;

  const target = await mk(project.rootFolderId, `Klasör yükle ${run}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${target}`);

  // 1. Pick a folder: Paket/a.txt, Paket/Alt/b.txt, Paket/Alt/Derin/c.txt (+ a junk file that is left out).
  const root = mkdtempSync(path.join(os.tmpdir(), "sk-up-"));
  const pack = path.join(root, `Paket-${run}`);
  mkdirSync(path.join(pack, "Alt", "Derin"), { recursive: true });
  writeFileSync(path.join(pack, "a.txt"), "a");
  writeFileSync(path.join(pack, "Alt", "b.txt"), "b");
  writeFileSync(path.join(pack, "Alt", "Derin", "c.txt"), "c");
  writeFileSync(path.join(pack, ".DS_Store"), "junk");
  await expect(page.getByTestId("upload-button")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("upload-button").click();
  await expect(page.getByTestId("upload-folder")).toBeVisible();
  await page.getByTestId("upload-folder-input").setInputFiles(pack);
  const dialog = page.getByRole("dialog", { name: /Yükle/ });
  await expect(dialog).toBeVisible();
  const rows = dialog.getByTestId("upload-row");
  await expect(rows).toHaveCount(3);
  await expect(dialog.getByTestId("upload-preview")).toContainText(`Paket-${run} / Alt / Derin`);
  await expect(dialog.getByText("yeni klasör").first()).toBeVisible();
  await expect(dialog.getByTestId("upload-version").first()).toHaveText("Yeni dosya");
  await dialog.getByRole("button", { name: "3 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V1" })).toHaveCount(3);
  await dialog.locator("button.primary", { hasText: "Kapat" }).click();
  const pkg = await sub(target, `Paket-${run}`);
  expect((await contentsOf(pkg)).files.map((f) => f.name)).toEqual(["a.txt"]);
  const alt = await sub(pkg, "Alt");
  expect((await contentsOf(alt)).files.map((f) => f.name)).toEqual(["b.txt"]);
  expect((await contentsOf(await sub(alt, "Derin"))).files.map((f) => f.name)).toEqual(["c.txt"]);

  // 2. Upload the same folder again: the files become version 2 (shown before upload), no folder is duplicated.
  await page.getByTestId("upload-button").click();
  await page.getByTestId("upload-folder-input").setInputFiles(pack);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("upload-version").first()).toContainText("V2");
  await expect(dialog.getByText("yeni klasör")).toHaveCount(0);
  await dialog.getByRole("button", { name: "3 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V2" })).toHaveCount(3);
  await dialog.locator("button.primary", { hasText: "Kapat" }).click();
  expect((await contentsOf(target)).folders.filter((f) => f.name === `Paket-${run}`)).toHaveLength(1);

  // 3. Drop a folder (webkitGetAsEntry): the structure is kept too.
  await page.evaluate((name) => {
    const file = (n: string) => new File([n], n, { type: "text/plain" });
    const fileEntry = (n: string) => ({ isFile: true, isDirectory: false, name: n, file: (ok: (f: File) => void) => ok(file(n)) });
    const dirEntry = (n: string, children: unknown[]) => ({
      isFile: false,
      isDirectory: true,
      name: n,
      createReader: () => {
        let done = false;
        return { readEntries: (ok: (e: unknown[]) => void) => (done ? ok([]) : ((done = true), ok(children))) };
      },
    });
    const entry = dirEntry(name, [fileEntry("x.txt"), dirEntry("Iç", [fileEntry("y.txt")])]);
    const event = new DragEvent("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files: [], items: [{ kind: "file", webkitGetAsEntry: () => entry }], dropEffect: "" },
    });
    document.querySelector(".docs")!.dispatchEvent(event);
  }, `Sürükle-${run}`);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("upload-row")).toHaveCount(2);
  await expect(dialog.getByTestId("upload-preview")).toContainText(`Sürükle-${run} / Iç`);
  await dialog.getByRole("button", { name: "2 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V1" })).toHaveCount(2);
  await dialog.locator("button.primary", { hasText: "Kapat" }).click();
  const dropped = await sub(target, `Sürükle-${run}`);
  expect((await contentsOf(dropped)).files.map((f) => f.name)).toEqual(["x.txt"]);
  expect((await contentsOf(await sub(dropped, "Iç"))).files.map((f) => f.name)).toEqual(["y.txt"]);

  // 4. Preview with a naming standard and a required attribute: fix both in the table.
  const std = await page.request.post(`${api}/naming-standards`, {
    data: { name: `Basit ${run}`, delimiter: "-", fields: [{ name: "Tip", type: "list", values: [{ code: "PL" }] }, { name: "No", type: "number", digits: 3 }] },
  });
  expect(std.ok(), await std.text()).toBe(true);
  const strict = await mk(project.rootFolderId, `Kurallı ${run}`);
  expect((await page.request.patch(`${api}/folders/${strict}`, { data: { namingStandardId: ((await std.json()) as { id: string }).id } })).ok()).toBe(true);
  const def = await page.request.post(`${api}/attribute-definitions`, { data: { name: `Disiplin ${run}`, type: "text", required: true } });
  const defId = ((await def.json()) as { id: string }).id;
  expect((await page.request.post(`${api}/folders/${strict}/attribute-bindings/${defId}`)).ok()).toBe(true);
  const seed = await page.request.post(`${api}/folders/${strict}/files`, {
    multipart: { file: { name: "PL-001.txt", mimeType: "text/plain", buffer: Buffer.from("v1") }, attributes: JSON.stringify({ [`Disiplin ${run}`]: "Mimari" }) },
  });
  expect(seed.ok(), await seed.text()).toBe(true);

  await page.goto(`/projects/${project.id}/files/${strict}`);
  await page.locator(".docs-toolbar input[type=file]").setInputFiles([
    { name: "PL-001.txt", mimeType: "text/plain", buffer: Buffer.from("v2") },
    { name: "kötü ad.txt", mimeType: "text/plain", buffer: Buffer.from("n") },
  ]);
  await expect(dialog).toBeVisible();
  const [existingRow, badRow] = [dialog.getByTestId("upload-row").nth(0), dialog.getByTestId("upload-row").nth(1)];
  await expect(existingRow.getByTestId("upload-version")).toContainText("V2");
  await expect(existingRow.getByTestId("upload-required")).toHaveCount(0); // the file already has its attribute
  await expect(badRow.getByTestId("upload-name-errors")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "1 Dosyayı Yükle" })).toBeVisible();
  // Fix the name in place; the check runs again.
  await badRow.getByTestId("upload-rename").fill("PL-002.txt");
  await expect(badRow.getByTestId("upload-name-errors")).toHaveCount(0);
  await expect(badRow.getByTestId("upload-version")).toHaveText("Yeni dosya");
  // The required attribute is missing for the new file: the button waits until it is filled in the row.
  await expect(badRow.getByTestId("upload-required")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "1 Dosyayı Yükle" })).toBeVisible();
  await badRow.getByTestId("upload-required").getByRole("textbox").fill("Statik");
  await expect(dialog.getByRole("button", { name: "2 Dosyayı Yükle" })).toBeVisible();
  await dialog.getByRole("button", { name: "2 Dosyayı Yükle" }).click();
  await expect(dialog.locator("td .badge.ok", { hasText: "V2" })).toBeVisible({ timeout: 20_000 });
  await expect(dialog.locator("td .badge.ok", { hasText: "V1" })).toBeVisible({ timeout: 20_000 });
  const final = await contentsOf(strict);
  expect(final.files.find((f) => f.name === "PL-002.txt")?.attributes[`Disiplin ${run}`]).toBe("Statik");
  expect(final.files.find((f) => f.name === "PL-001.txt")?.currentVersion).toBe(2);
});
