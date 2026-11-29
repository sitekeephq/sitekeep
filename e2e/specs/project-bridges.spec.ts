import { test } from "../support/fixtures";
import { bridgesFlow } from "../support/bridges-flow";

test("bridges between projects: off by default, share a folder, read it in the other project", async ({ page, request }) => {
  test.setTimeout(90_000);
  await bridgesFlow(page, request);
});
