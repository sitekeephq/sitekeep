import { test } from "../support/fixtures";
import { odataFlow } from "../support/odata-flow";

test("iPhone: Data Connector switch in the Privacy Centre", async ({ page }) => {
  await odataFlow(page);
});
