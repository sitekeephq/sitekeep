import { test } from "../support/fixtures";
import { importLabelledTopic } from "../support/bcf-location";

test("BCF import: a label naming a project location fills Konum and stays a label (#206)", async ({ page, request }) => {
  await importLabelledTopic(page, request);
});
