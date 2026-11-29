/** "Bildirim Kuralları" on an iPhone fits the screen (Platform 0.6.0+). */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { platformAtLeast } from "../support/platform-notify";

needsModules("platform");

test("iPhone: notification rules page fits the screen", async ({ page, request }) => {
  test.skip(!platformAtLeast(6), "Platform 0.6.0+");
  const code = `NM${randomUUID().slice(0, 5).toUpperCase()}`;
  const project = (await (await request.post("/api/v1/projects", { data: { code, name: `Kurallar ${code}` } })).json()) as { id: string };
  await page.goto(`/projects/${project.id}/notify-rules`);
  await expect(page.getByTestId("notify-channels")).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
});
