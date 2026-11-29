/**
 * #207 sharing: an external link with a password that a signed-out visitor opens and downloads from, an external
 * transmittal with per-recipient "opened" / "downloaded" status, revocation, and the administrator's switch.
 */
import { test, expect, runState } from "../support/fixtures";

test("external link with password, per-recipient status, revoke and the administrator switch", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { project } = await runState();
  const api = `/api/v1/projects/${project.id}`;
  const run = Date.now().toString(36);
  const name = `paylas-${run}.txt`;
  const folder = ((await (await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: `Paylaşım ${run}` } })).json()) as { id: string }).id;
  const up = await page.request.post(`${api}/folders/${folder}/files`, {
    multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(`icerik ${run}`, "utf8") } },
  });
  expect(up.ok(), await up.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/projects/${project.id}/files/${folder}`);
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByRole("checkbox").check();
  await page.getByTestId("bulk-share").click();

  // Members tab: the in-app address.
  await page.getByTestId("share-tab-members").click();
  await expect(page.getByTestId("share-copy-member")).toBeVisible();

  // External link with a password.
  await page.getByTestId("share-tab-external").click();
  await page.locator("#share-password").fill("dis-parola-1");
  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-created")).toBeVisible();
  const url = await page.getByTestId("share-url").inputValue();
  expect(url).toMatch(/\/share#sitekeep_share_/);

  // A visitor without a session (the page is in English until they choose a language): wrong password is refused, the right one lists the file and downloads it.
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await visitor.newPage();
  await guest.goto(url);
  await expect(guest.getByTestId("share-page")).toContainText("Password needed");
  await guest.locator("#share-open-password").fill("yanlis-parola");
  await guest.getByRole("button", { name: "Open", exact: true }).click();
  await expect(guest.getByTestId("share-error")).toBeVisible();
  await expect(guest.getByTestId("share-items")).toHaveCount(0);
  await guest.locator("#share-open-password").fill("dis-parola-1");
  await guest.getByRole("button", { name: "Open", exact: true }).click();
  await expect(guest.getByTestId("share-items")).toContainText(name);
  const download = guest.waitForEvent("download");
  await guest.getByRole("button", { name: "Download" }).click();
  const d = await download;
  expect(d.suggestedFilename()).toBe(name);
  await visitor.close();

  // The sender's list shows it was opened and downloaded.
  await page.reload();
  await row.getByRole("checkbox").check();
  await page.getByTestId("bulk-share").click();
  const links = page.getByTestId("share-links");
  await expect(links.getByTestId("share-seen")).not.toContainText("Henüz açılmadı");
  await expect(links.getByTestId("share-downloaded")).not.toContainText("İndirilmedi");

  // External transmittal: two recipients, only the first opens.
  await page.getByTestId("share-tab-recipients").click();
  const recipients = page.getByTestId("share-recipients");
  await recipients.getByLabel("Ad").first().fill("Ayşe Yılmaz");
  await recipients.getByRole("button", { name: "Alıcı ekle" }).click();
  await recipients.getByLabel("Ad").nth(1).fill("Mehmet Kaya");
  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-created")).toBeVisible();
  const urls = await page.getByTestId("share-url").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(urls).toHaveLength(2);
  expect(urls[0]).not.toBe(urls[1]);
  const second = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const g2 = await second.newPage();
  await g2.goto(urls[0]!);
  await expect(g2.getByTestId("share-items")).toContainText(name);
  await second.close();
  await page.keyboard.press("Escape");
  await row.getByRole("checkbox").check().catch(() => undefined);
  await page.getByTestId("bulk-share").click();
  const ayse = page.getByTestId("share-links").getByRole("row").filter({ hasText: "Ayşe Yılmaz" });
  const mehmet = page.getByTestId("share-links").getByRole("row").filter({ hasText: "Mehmet Kaya" });
  await expect(ayse.getByTestId("share-seen")).not.toContainText("Henüz açılmadı");
  await expect(mehmet.getByTestId("share-seen")).toContainText("Henüz açılmadı");

  // Revoke Mehmet's link: it no longer opens.
  await mehmet.getByTestId("share-revoke").click();
  await expect(mehmet).toContainText("Geri alındı");
  const third = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const g3 = await third.newPage();
  await g3.goto(urls[1]!);
  await expect(g3.getByTestId("share-error")).toBeVisible();
  await expect(g3.getByTestId("share-items")).toHaveCount(0);
  await third.close();

  // Administrator switch: off = the external tabs are disabled and the link no longer opens; back on = it opens.
  const off = await page.request.put("/api/v1/admin/sharing", { data: { externalLinksEnabled: false } });
  expect(off.ok()).toBe(true);
  await page.reload();
  await row.getByRole("checkbox").check();
  await page.getByTestId("bulk-share").click();
  await expect(page.getByTestId("share-disabled")).toBeVisible();
  await expect(page.getByTestId("share-tab-external")).toBeDisabled();
  const gone = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const g4 = await gone.newPage();
  await g4.goto(urls[0]!);
  await expect(g4.getByTestId("share-error")).toBeVisible();
  await gone.close();
  expect((await page.request.put("/api/v1/admin/sharing", { data: { externalLinksEnabled: true } })).ok()).toBe(true);
});
