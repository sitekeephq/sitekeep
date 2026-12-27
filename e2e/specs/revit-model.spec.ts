/**
 * Revit models (docs/features/MODEL_FORMATS.md, Connect "Revit models"): an uploaded .rvt is converted to IFC on
 * the server and opens in the model viewer; the file panel says what it was converted from and offers the
 * converted IFC for download; model queries read its elements; it opens in the 3D view chosen in Revit (Publish
 * Settings, Starting View or {3D}) and the visibility panel switches between its 3D views.
 *
 * Needs Connect, the real converter and a Revit file, so it runs only on demand:
 *   SITEKEEP_RVT_IFC_PATH=<rvt-ifc> RVT_SAMPLE=<file.rvt> npm run e2e -- --project=chromium revit-model
 * (CI has no Revit file: skipped there.)
 */
import { readFile } from "node:fs/promises";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { uploadProjectFile, waitForIfcReady } from "../support/seed-files";

const SAMPLE = process.env.RVT_SAMPLE;

test.describe("Revit models", () => {
  needsModules("connect");
  test.skip(!SAMPLE || !process.env.SITEKEEP_RVT_IFC_PATH, "needs RVT_SAMPLE and SITEKEEP_RVT_IFC_PATH");

  test("an uploaded .rvt opens in the model viewer, says where it came from and answers model queries", async ({ page, diagnostics }, info) => {
    void diagnostics;
    test.setTimeout(240_000);
    const { project } = await runState();
    const name = `e2e-revit-${Date.now().toString(36)}.rvt`;
    const { fileId } = await uploadProjectFile(page.request, project.id, project.rootFolderId, name, await readFile(SAMPLE!), "application/octet-stream");
    const file = await waitForIfcReady(page.request, project.id, fileId);
    expect(file.latest.ifcSummary.elementCount).toBeGreaterThan(0);
    expect(file.latest.ifcSummary.source).toMatchObject({ format: "rvt", tool: expect.stringMatching(/^rvt-rs \d/), sourceVersion: expect.stringMatching(/^20\d\d$/) });

    // Model viewer.
    await page.goto(`/projects/${project.id}/viewer?v=${file.latest.id}`);
    await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 120_000 });
    await page.getByRole("button", { name: /Sığdır/ }).click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath("revit-viewer.png") });

    // File panel: model icon in the list, "converted from RVT 20xx" in the panel.
    await page.goto(`/projects/${project.id}/files/${project.rootFolderId}?file=${fileId}`);
    const note = page.getByTestId("model-source");
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toContainText(`RVT ${file.latest.ifcSummary.source.sourceVersion} dosyasından otomatik dönüştürüldü`);
    // Parameter changes write the IFC file itself: not offered for a converted model.
    await expect(page.getByRole("button", { name: /Parametre Değişiklikleri/ })).toHaveCount(0);
    // The converted IFC is kept: "IFC İndir" downloads it (an IFC file, named after the .rvt).
    const ifcLink = page.getByTestId("ifc-download");
    await expect(ifcLink).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), ifcLink.click()]);
    expect(download.suggestedFilename()).toBe(name.replace(/\.rvt$/, ".ifc"));
    // The administrator can convert it again.
    await expect(page.getByRole("button", { name: /Yeniden Dönüştür/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath("revit-file-panel.png") });

    // Element index: walls of the converted model.
    const q = await page.request.post(`/api/v1/projects/${project.id}/versions/${file.latest.id}/model-query`, { data: { query: { classes: ["IfcWall"] } } });
    expect(q.status(), await q.text()).toBe(200);
    expect((await q.json()).count).toBeGreaterThan(0);

    // A second version (RVT_SAMPLE_V2, else the same file again) is converted too and compares with the first.
    await uploadProjectFile(page.request, project.id, project.rootFolderId, name, await readFile(process.env.RVT_SAMPLE_V2 || SAMPLE!), "application/octet-stream");
    await expect.poll(async () => (await (await page.request.get(`/api/v1/projects/${project.id}/files/${fileId}`)).json()).latest.id, { timeout: 30_000 }).not.toBe(file.latest.id);
    const second = await waitForIfcReady(page.request, project.id, fileId);
    const diff = await page.request.post(`/api/v1/projects/${project.id}/versions/${second.latest.id}/model-query`, {
      data: { query: { change: ["added", "changed", "removed"] }, compareFrom: file.latest.id },
    });
    expect(diff.status(), await diff.text()).toBe(200);
    expect(typeof (await diff.json()).count).toBe("number");
  });

  test("a converted model counts its approximate elements, shows its geometry share and marks them in the viewer", async ({ page, diagnostics }, info) => {
    void diagnostics;
    test.setTimeout(240_000);
    const shots = process.env.APPROX_SHOTS;
    const shot = (name: string) => (shots ? `${shots}/${name}` : info.outputPath(name));
    const { project } = await runState();
    const name = `e2e-revit-geometry-${Date.now().toString(36)}.rvt`;
    const { fileId } = await uploadProjectFile(page.request, project.id, project.rootFolderId, name, await readFile(SAMPLE!), "application/octet-stream");
    const file = await waitForIfcReady(page.request, project.id, fileId);
    // Counted when the model was built (Connect's ModelFormat.geometry over the element index).
    const geometry = file.latest.ifcSummary.source.geometry as { exact: number; approximate: number; hidden: number; byReason: Record<string, number> };
    expect(geometry.exact + geometry.approximate).toBeGreaterThan(0);
    const marks = await (await page.request.get(`/api/v1/projects/${project.id}/versions/${file.latest.id}/geometry`)).json();
    expect(Object.keys(marks.elements)).toHaveLength(geometry.approximate);
    expect(marks.quality).toEqual(geometry);
    const percent = Math.floor((geometry.exact / (geometry.exact + geometry.approximate)) * 100);

    await page.goto(`/projects/${project.id}/files/${project.rootFolderId}?file=${fileId}`);
    const badge = page.getByTestId("geometry-note").getByTestId("geometry-badge");
    await expect(badge).toHaveText(`Geometri %${percent} tam`, { timeout: 30_000 });
    await page.getByTestId("geometry-note").locator("xpath=ancestor::div[contains(@class,'card')][1]").screenshot({ path: shot("revit-drawer.png") });

    await page.goto(`/projects/${project.id}/viewer?v=${file.latest.id}`);
    await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 120_000 });
    if (percent < 90) await expect(page.locator(".model-item").filter({ hasText: name }).getByTestId("geometry-badge")).toHaveText(`Geometri %${percent} tam`);
    await page.getByRole("button", { name: /Sığdır/ }).click();
    await page.getByRole("button", { name: "Görünürlük", exact: true }).click();
    const modes = page.getByRole("radiogroup", { name: "Yaklaşık geometri" });
    if (geometry.approximate === 0) {
      await expect(page.getByTestId("approx-geometry")).toHaveCount(0);
      return;
    }
    await expect(modes).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot("revit-goster.png") });
    await modes.getByRole("radio", { name: "Vurgula" }).click();
    await expect(page.getByTestId("approx-legend")).toContainText("Yaklaşık geometri ·");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot("revit-vurgula.png") });
    await modes.getByRole("radio", { name: "Gizle" }).click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot("revit-gizle.png") });
  });

  test("a converted model opens in its default Revit view and the picker switches views", async ({ page, diagnostics }, info) => {
    void diagnostics;
    test.setTimeout(240_000);
    const { project } = await runState();
    const name = `e2e-revit-views-${Date.now().toString(36)}.rvt`;
    const { fileId } = await uploadProjectFile(page.request, project.id, project.rootFolderId, name, await readFile(SAMPLE!), "application/octet-stream");
    const file = await waitForIfcReady(page.request, project.id, fileId);
    const summary = file.latest.ifcSummary.source.views as { defaultView: string | null; defaultSource: string | null; count: number; published: number } | undefined;
    test.skip(!summary, "the installed rvt-ifc has no --views-json");
    expect(summary!.count).toBeGreaterThan(0);
    const res = await page.request.get(`/api/v1/projects/${project.id}/versions/${file.latest.id}/views`);
    expect(res.status(), await res.text()).toBe(200);
    const views = (await res.json()) as { schema: string; default_view: number | null; views: { id: number; name: string; default: boolean; hidden: string[] }[] };
    expect(views.schema).toMatch(/^rvt-rs\/revit-views\//);
    expect(views.views).toHaveLength(summary!.count);
    const first = views.views.find((v) => v.default) ?? null;
    expect(first?.name ?? null).toBe(summary!.defaultView);

    await page.goto(`/projects/${project.id}/viewer?v=${file.latest.id}`);
    await expect(page.getByRole("button", { name: /Sığdır/ })).toBeEnabled({ timeout: 120_000 });
    await page.getByRole("button", { name: "Görünürlük", exact: true }).click();
    const picker = page.getByTestId("revit-views");
    await expect(picker).toBeVisible({ timeout: 30_000 });
    const select = picker.getByRole("combobox", { name: "Revit görünümleri" });
    await expect(select).toHaveValue(first ? String(first.id) : "");
    if (first) await expect(picker).toContainText(`Bu görünümde ${first.hidden.length} eleman gizli.`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath("revit-default-view.png") });
    await select.selectOption("");
    await expect(picker).toContainText("Tüm elemanlar gösteriliyor.");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath("revit-all-elements.png") });
    const other = views.views.find((v) => !v.default);
    if (other) {
      await select.selectOption(String(other.id));
      await expect(picker).toContainText(`Bu görünümde ${other.hidden.length} eleman gizli.`);
    }
  });
});
