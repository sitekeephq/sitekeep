import { test } from "../support/fixtures";
import { adminProjectsFlow } from "../support/admin-projects-flow";

test("iPhone: administration projects tab fits and archives a project", async ({ page, request }) => {
  test.setTimeout(120_000);
  await adminProjectsFlow(page, request, true);
});
