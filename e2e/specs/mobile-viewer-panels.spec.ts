/** 3D viewer panels on the iPhone, from "Diğer" (#207). Core only. */
import { test } from "../support/fixtures";
import { viewerPanelsFlow } from "../support/viewer-panels-flow";

test("iPhone viewer panels: tree, search, saved views, split view", async ({ page }) => {
  test.setTimeout(240_000);
  await viewerPanelsFlow(page, true);
});
