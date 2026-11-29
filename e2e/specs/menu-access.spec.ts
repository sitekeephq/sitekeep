import { test } from "../support/fixtures";
import { menuAccessFlow } from "../support/menu-access-flow";

test("project menu and permissions: hide an entry and restrict a module", async ({ page, request }) => {
  test.setTimeout(90_000);
  await menuAccessFlow(page, request, false);
});
