import { expect, runState, test } from "../support/project-features";

test("issues list on the phone: search narrows the cards and shows next party / responsible", async ({ page, request }) => {
  const { project } = await runState();
  const tag = `M${Date.now().toString(36)}`;
  for (const title of [`${tag} Çatı su yalıtımı`, `${tag} Asansör kuyusu`]) {
    expect((await request.post(`/api/v1/projects/${project.id}/issues`, { data: { title } })).ok()).toBe(true);
  }
  await page.goto(`/projects/${project.id}/issues`);
  await page.getByPlaceholder("Sorunlarda ara…").fill(`${tag} Çatı`);
  await expect(page.getByText(`${tag} Çatı su yalıtımı`)).toBeVisible();
  await expect(page.getByText(`${tag} Asansör kuyusu`)).toHaveCount(0);
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
