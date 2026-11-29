import { test } from "../support/fixtures";
import { assetsFlow } from "../support/assets-flow";

test("assets register: create, search, edit, CSV, delete", async ({ page }) => {
  test.setTimeout(90_000);
  await assetsFlow(page, false);
});
