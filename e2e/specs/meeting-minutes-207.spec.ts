/** Meeting attendance and "Tutanağı Yayınla ve Gönder" (#207). */
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { manageHasMinutesPublishing, seedMeeting } from "../support/meeting-minutes";

needsModules("manage");

test("attendance per attendee and minutes sent to the participants", async ({ page, request }) => {
  test.skip(!manageHasMinutesPublishing(), "Manage 0.7.0+");
  test.setTimeout(90_000);
  const { project } = await runState();
  const m = await seedMeeting(request, project.id);
  await page.goto(`/projects/${project.id}/works/${m.id}`);
  const attendance = page.getByTestId("meeting-attendance");
  await expect(attendance).toHaveCount(2);
  await expect(attendance.first()).toHaveValue("present");
  await attendance.first().selectOption("excused");
  await page.getByRole("button", { name: "Kaydet", exact: true }).first().click();
  await expect.poll(async () => {
    const w = (await (await request.get(`/api/v1/projects/${project.id}/works/${m.id}`)).json()) as { build: { meeting: { attendees: { attendance?: string }[] } } };
    return w.build.meeting.attendees[0]?.attendance;
  }).toBe("excused");
  await page.getByTestId("minutes-publish").click();
  await expect(page.getByText(/Tutanak 1 kişiye gönderildi; hesabı olmayan 1 dış katılımcıya gönderilmedi\./)).toBeVisible();
  await expect(page.getByTestId("minutes-publication")).toContainText("Son gönderim");
  await expect(page.getByTestId("minutes-publish")).toHaveText("Güncel Tutanağı Tekrar Gönder");
});
