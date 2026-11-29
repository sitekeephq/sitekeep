/** Sorun Alanları on an iPhone: the field editor fits the screen. */
import { randomUUID } from "node:crypto";
import { expect, test } from "../support/fixtures";

test("iPhone: Sorun Alanları editor fits the screen", async ({ page, request }) => {
  const code = `SM${randomUUID().slice(0, 5).toUpperCase()}`;
  const project = (await (await request.post("/api/v1/projects", { data: { code, name: `Sorun alanları ${code}` } })).json()) as { id: string };
  await request.put(`/api/v1/projects/${project.id}/issue-fields`, { data: { fields: [{ name: "Blok", type: "list", options: ["A", "B"] }, { name: "Kat", type: "text", required: true }] } });
  await page.goto(`/projects/${project.id}/settings?sekme=sorun-alanlari`);
  await expect(page.getByTestId("issue-field-row")).toHaveCount(2);
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
});
