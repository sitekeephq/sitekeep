import { test } from "../support/fixtures";
import { pageTourFlow } from "../support/page-tour-flow";

test("iPhone page tour: bubble beside the target, no navigation", async ({ page }) => {
  await pageTourFlow(page);
});
