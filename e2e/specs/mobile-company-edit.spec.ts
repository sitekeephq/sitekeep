import { test } from "../support/fixtures";
import { companyEditFlow } from "../support/company-edit-flow";

test("iPhone: firms warning and the company edit form fit the screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  await companyEditFlow(page, request, true);
});
