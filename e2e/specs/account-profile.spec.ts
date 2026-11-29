import { test } from "../support/fixtures";
import { profileFlow } from "../support/profile-flow";

test("Hesabım profile card: projects, title and phone", async ({ page }) => {
  await profileFlow(page, false);
});
