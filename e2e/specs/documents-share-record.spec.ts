/**
 * #207: an external transmittal is filed under the Works transmittal record that already holds its file;
 * the record shows the external recipients with their "seen" / "downloaded" status.
 */
import { test, expect, runState } from "../support/fixtures";

test("external transmittal filed under the Works transmittal record of its file", async ({ page }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const name = `kayit-${run}.txt`;
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Kayıtlı ${run}` } })).json()) as { id: string }).id;
  const up = await page.request.post(`${api}/folders/${folder}/files`, { multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(run, "utf8") } } });
  const fileId = ((await up.json()) as { results: { fileId: string }[] }).results[0]!.fileId;
  const versionId = ((await (await page.request.get(`${api}/files/${fileId}`)).json()) as { latest: { id: string } }).latest.id;
  const work = await page.request.post(`${api}/works`, {
    data: { typeKey: "transmittal", title: `Gönderim ${run}`, fields: { amac: "bilgi" }, links: [{ kind: "file_version", targetId: versionId, role: "ek" }] },
  });
  expect(work.ok(), await work.text()).toBe(true);
  const { id: workId, number } = (await work.json()) as { id: string; number: string };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${folder}`);
  const row = page.getByRole("row").filter({ hasText: name });
  await row.getByRole("checkbox").check();
  await page.getByTestId("bulk-share").click();
  await page.getByTestId("share-tab-recipients").click();
  // The record that holds the file is chosen already.
  await expect(page.getByTestId("share-record")).toHaveValue(workId);
  await page.getByTestId("share-recipients").getByLabel("Ad").first().fill("Ayşe Yılmaz");
  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-created")).toBeVisible();
  await expect(page.getByTestId("share-links").getByTestId("share-record-link").first()).toHaveText(number);

  // The record lists its external recipient.
  await page.goto(`/projects/${project.id}/works/${workId}`);
  await expect(page.getByTestId("work-external-sends")).toContainText("Ayşe Yılmaz");
});
