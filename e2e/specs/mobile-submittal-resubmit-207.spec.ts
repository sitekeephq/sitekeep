/** Revise and resubmit on an iPhone: the button and the checkbox fit; revising without it leaves a draft. */
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { withRevisedSubmittal } from "../support/submittal-resubmit";

needsModules("manage");

test("iPhone: revise without resubmitting leaves Rev 1 as a draft", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await runState();
  await withRevisedSubmittal(request, project.id, async (id) => {
    await page.goto(`/projects/${project.id}/works/${id}?bolum=teknik-onaylar`);
    await expect(page.getByTestId("work-revise")).toBeVisible();
    await expect(page.getByTestId("work-revise-resubmit")).toBeVisible();
    const extra = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    expect(extra, "the page should not scroll sideways").toBeLessThanOrEqual(1);
    await page.getByTestId("work-revise").click();
    await expect.poll(async () => ((await (await request.get(`/api/v1/projects/${project.id}/works/${id}`)).json()) as { status: string }).status).toBe("taslak");
  });
});
