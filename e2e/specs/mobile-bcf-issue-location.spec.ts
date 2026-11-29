import { expect, test } from "../support/fixtures";
import { importLabelledTopic } from "../support/bcf-location";

test("mobile: BCF-imported issue shows its location from the label (#206)", async ({ page, request }) => {
  const { detail } = await importLabelledTopic(page, request);
  const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await expect(detail).toBeVisible();
});
