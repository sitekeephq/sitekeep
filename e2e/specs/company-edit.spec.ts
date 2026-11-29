import { test } from "../support/fixtures";
import { companyEditFlow } from "../support/company-edit-flow";

test("firms: missing short code warning and the company edit form", async ({ page, request }) => {
  test.setTimeout(90_000);
  await companyEditFlow(page, request, false);
});
