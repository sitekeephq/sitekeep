import { test } from "../support/fixtures";
import { pageTourFlow } from "../support/page-tour-flow";

test("page tour: steps on the current page only, Esc closes", async ({ page }) => {
  await pageTourFlow(page);
});
