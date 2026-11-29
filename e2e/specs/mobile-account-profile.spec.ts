import { test } from "../support/fixtures";
import { profileFlow } from "../support/profile-flow";

test("iPhone Hesabım profile card fits and saves", async ({ page }) => {
  await profileFlow(page, true);
});
