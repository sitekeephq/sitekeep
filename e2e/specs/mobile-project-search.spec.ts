/** Project search on an iPhone (#207): the Ara button opens it; it fits the screen and Esc closes it. */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";

test("iPhone: project search opens from the top bar and fits the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const s = randomUUID().slice(0, 6).toUpperCase();
  const created = await request.post("/api/v1/projects", { data: { code: `PM${s}`, name: `Mobil Arama ${s}` } });
  const p = (await created.json()) as { id: string };
  await request.post(`/api/v1/projects/${p.id}/issues`, { data: { title: `Duvar sorunu ${s}` } });
  await page.goto(`/projects/${p.id}/today`);
  await page.getByRole("button", { name: "Projede ara" }).first().click();
  const box = page.getByRole("dialog", { name: "Projede ara" });
  await box.getByRole("combobox").fill(`Duvar sorunu ${s}`);
  await expect(box.getByRole("option").first()).toBeVisible();
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
});
