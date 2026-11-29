import { test } from "../support/fixtures";
import { webdavFlow } from "../support/webdav-flow";

test("iPhone: WebDAV switch in the Privacy Centre", async ({ page }) => {
  await webdavFlow(page);
});
