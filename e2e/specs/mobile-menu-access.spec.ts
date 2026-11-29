import { test } from "../support/fixtures";
import { menuAccessFlow } from "../support/menu-access-flow";

test("iPhone: menu and permissions settings fit and hide an entry", async ({ page, request }) => {
  test.setTimeout(90_000);
  await menuAccessFlow(page, request, true);
});
