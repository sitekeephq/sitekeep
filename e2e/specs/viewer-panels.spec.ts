/** 3D viewer: model tree, search, saved views (server, sharing, ?view=), 2D/3D split (#207). Core only. */
import { test } from "../support/fixtures";
import { viewerPanelsFlow } from "../support/viewer-panels-flow";

test("viewer panels: tree, search, saved views with sharing and links, split view", async ({ page }) => {
  test.setTimeout(240_000);
  await viewerPanelsFlow(page, false);
});
