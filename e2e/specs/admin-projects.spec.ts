import { test } from "../support/fixtures";
import { adminProjectsFlow } from "../support/admin-projects-flow";

test("administration projects: archive, template library, copy from a project", async ({ page, request }) => {
  test.setTimeout(120_000);
  await adminProjectsFlow(page, request, false);
});
