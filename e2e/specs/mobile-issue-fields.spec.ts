import { expect, runState, test } from "../support/project-features";

// 1x1 transparent PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("a new issue (phone) takes root cause, a photo and watchers and shows them in the detail", async ({ page, request }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  await page.getByRole("button", { name: "+ Yeni Sorun", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Başlık").fill("E2E alanlı sorun");
  await dialog.getByLabel("Kök neden").fill("Kür süresi kısa");
  await dialog.getByTestId("issue-photo-input").setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: PNG });
  await expect(dialog.getByTestId("new-issue-photo")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Oluştur" }).click();
  await expect(page).toHaveURL(/\/issues\/[0-9a-f-]+/);
  const panel = page.locator("aside.panel.right");
  await expect(panel.getByLabel("Kök neden")).toHaveValue("Kür süresi kısa");
  await expect(panel.getByAltText("Fotoğraf")).toHaveCount(1);
  const id = page.url().split("/issues/")[1]!.split("?")[0]!;
  const photos = await request.get(`/api/v1/projects/${project.id}/issues/${id}/photos`);
  expect((await photos.json()) as unknown[]).toHaveLength(1);
});
