import { test } from "../support/fixtures";
import { bridgesFlow } from "../support/bridges-flow";

test("iPhone bridges between projects fit and work", async ({ page, request }) => {
  test.setTimeout(90_000);
  await bridgesFlow(page, request);
});
