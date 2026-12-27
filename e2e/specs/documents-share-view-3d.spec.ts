/**
 * View on the page behind an external link for models and drawings (docs/features/DOCUMENT_SHARING.md#view-in-the-browser):
 * a signed-out recipient opens the IFC fixture in the read-only 3D viewer and a DXF in the read-only 2D viewer, both
 * from their viewer data through a view session (never the original file). Viewing counts as opened, not downloaded.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, runState } from "../support/fixtures";
import { E2E_FIXTURES, uploadProjectFile, uploadServerIfc } from "../support/seed-files";

test("the recipient views a shared model in 3D and a drawing in 2D without downloading them", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `3B Paylaşım ${run}` } })).json()) as { id: string }).id;
  const ifc = await uploadServerIfc(page.request, project.id, folder, "sample-wall.ifc", `bina-${run}.ifc`);
  const dxfName = `kat-${run}.dxf`;
  const { fileId } = await uploadProjectFile(page.request, project.id, folder, dxfName, await readFile(path.join(E2E_FIXTURES, "layers.dxf")), "image/vnd.dxf");
  const dxfVersion = ((await (await page.request.get(`${api}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;
  // The drawing's 2D scene, built after upload.
  await expect
    .poll(
      async () => {
        const s = await (await page.request.get(`${api}/versions/${dxfVersion}/preview`)).json();
        return s.previews.find((p: { kind: string }) => p.kind === "scene")?.status;
      },
      { timeout: 90_000 },
    )
    .toBe("ready");

  const created = await page.request.post(`${api}/shares`, { data: { versionIds: [ifc.versionId, dxfVersion], title: `3B ${run}` } });
  expect(created.ok(), await created.text()).toBe(true);
  const link = ((await created.json()) as { links: { id: string; url: string }[] }).links[0]!;

  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await visitor.newPage();
  let downloads = 0;
  guest.on("download", () => downloads++);
  const fetched: string[] = [];
  guest.on("request", (r) => fetched.push(new URL(r.url()).pathname));
  await guest.goto(link.url);
  const items = guest.getByTestId("share-items");
  const itemRow = (name: string) => items.getByRole("row").filter({ hasText: name });
  await expect(itemRow(ifc.name)).toBeVisible();

  // The model in 3D: loaded from the session's Fragments; Fit works.
  await itemRow(ifc.name).getByTestId("share-view").click();
  const model = guest.getByTestId("share-viewer-model");
  await expect(model).toHaveAttribute("data-loaded", "true", { timeout: 60_000 });
  await expect(model.locator("canvas")).toBeVisible();
  await model.getByTestId("share-3d-fit").click();
  const models = await guest.evaluate(() => (window as unknown as { __skSharedViewer?: { loadedIds: string[] } }).__skSharedViewer?.loadedIds.length ?? 0);
  expect(models).toBe(1);
  await guest.keyboard.press("Escape");
  await expect(guest.getByTestId("share-viewer")).toHaveCount(0);

  // The drawing in 2D from its scene.
  await itemRow(dxfName).getByTestId("share-view").click();
  const drawing = guest.getByTestId("share-viewer-drawing");
  await expect(drawing).toHaveAttribute("data-loaded", "true", { timeout: 60_000 });
  await expect(drawing.locator("canvas")).toBeVisible();
  await drawing.getByTestId("share-2d-fit").click();
  await guest.keyboard.press("Escape");

  expect(downloads).toBe(0);
  // Only the share's own addresses: the view session's model and scene, never an app route or a download.
  expect(fetched.some((p) => /\/public\/shares\/session\/[\w-]+\/model$/.test(p))).toBe(true);
  expect(fetched.some((p) => /\/public\/shares\/session\/[\w-]+\/scene$/.test(p))).toBe(true);
  expect(fetched.filter((p) => p.startsWith("/api/v1/projects/"))).toEqual([]);
  expect(fetched.some((p) => p.includes("/public/shares/file/"))).toBe(false);
  await visitor.close();

  // The sender's list: opened, not downloaded.
  const shares = (await (await page.request.get(`${api}/shares`)).json()) as { id: string; firstSeenAt: string | null; downloadCount: number; lastDownloadAt: string | null }[];
  const row = shares.find((s) => s.id === link.id)!;
  expect(row.firstSeenAt).not.toBeNull();
  expect(row.downloadCount).toBe(0);
  expect(row.lastDownloadAt).toBeNull();
});
