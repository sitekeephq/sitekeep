/** Phone (#207 §7): "Fotoğraftan Sorun" opens the camera and the new issue with the photo; 44 px touch targets. */
import { expect, runState, test } from "../support/fixtures";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("iPhone: issue from a photo in one tap, large touch targets", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/issues`);
  const camera = page.getByTestId("issue-from-photo");
  await expect(camera).toBeVisible();
  expect((await camera.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByRole("button", { name: "+ Yeni Sorun", exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await page.getByTestId("issue-camera-input").setInputFiles({ name: "saha.png", mimeType: "image/png", buffer: PNG });
  const dialog = page.getByRole("dialog", { name: "Yeni Sorun" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("new-issue-photo")).toHaveCount(1);
  await dialog.getByLabel("Başlık").fill("Fotoğraftan sorun");
  await dialog.getByRole("button", { name: "Oluştur" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/issues\/[0-9a-f-]{36}/);
});
