import { test } from "../support/fixtures";
import { odataFlow } from "../support/odata-flow";

test("Data Connector: off by default, switched in the Privacy Centre", async ({ page }) => {
  await odataFlow(page);
});
