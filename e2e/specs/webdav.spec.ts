import { test } from "../support/fixtures";
import { webdavFlow } from "../support/webdav-flow";

test("WebDAV desktop view: off by default, switched in the Privacy Centre", async ({ page }) => {
  await webdavFlow(page);
});
