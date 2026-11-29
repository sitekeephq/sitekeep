import { test } from "../support/fixtures";
import { assetsFlow } from "../support/assets-flow";

test("iPhone assets register fits and works", async ({ page }) => {
  test.setTimeout(90_000);
  await assetsFlow(page, true);
});
