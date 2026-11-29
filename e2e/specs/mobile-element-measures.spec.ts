import { test } from "../support/fixtures";
import { measuresFlow } from "../support/measures-flow";

test("iPhone viewer: measures of the tapped element", async ({ page }) => {
  test.setTimeout(180_000);
  await measuresFlow(page, true);
});
