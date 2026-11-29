/** "Yeni Revizyon ve Tekrar Gönder" (#207): Rev+1 goes straight back into the same review. */
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { withRevisedSubmittal } from "../support/submittal-resubmit";

needsModules("manage");

test("revise with 'Hemen tekrar onaya gönder' resubmits Rev 1", async ({ page, request }) => {
  test.setTimeout(90_000);
  const { project } = await runState();
  await withRevisedSubmittal(request, project.id, async (id) => {
    await page.goto(`/projects/${project.id}/works/${id}?bolum=teknik-onaylar`);
    const box = page.getByTestId("work-revise-resubmit");
    await expect(box).not.toBeChecked();
    await box.check();
    await page.getByTestId("work-revise").click();
    await expect.poll(async () => ((await (await request.get(`/api/v1/projects/${project.id}/works/${id}`)).json()) as { status: string }).status).toBe("incelemede");
    const w = (await (await request.get(`/api/v1/projects/${project.id}/works/${id}`)).json()) as { build: { rev: number } };
    expect(w.build.rev).toBe(1);
  });
});
