import { test } from "../support/fixtures";
import { measuresFlow } from "../support/measures-flow";

test("viewer: measures of the selected element", async ({ page }) => {
  test.setTimeout(180_000);
  await measuresFlow(page, false);
});
