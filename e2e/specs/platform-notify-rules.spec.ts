/** "Bildirim Kuralları" (#189) and a dashboard's e-mail schedule (#207), Platform 0.6.0+. */
import { randomUUID } from "node:crypto";
import { test, expect } from "../support/fixtures";
import { needsModules } from "../support/modules";
import { platformAtLeast } from "../support/platform-notify";

needsModules("platform");

test("notification rules page: digest choice, a firm rule, a template and a channel; a report e-mail schedule", async ({ page, request }) => {
  test.skip(!platformAtLeast(6), "Platform 0.6.0+");
  test.setTimeout(120_000);
  const code = `NR${randomUUID().slice(0, 5).toUpperCase()}`;
  const project = (await (await request.post("/api/v1/projects", { data: { code, name: `Kurallar ${code}` } })).json()) as { id: string };
  const firm = (await (await request.post("/api/v1/companies", { data: { name: `Firma ${code}` } })).json()) as { id: string };
  await request.post(`/api/v1/projects/${project.id}/companies`, { data: { companyId: firm.id } });

  await page.goto(`/projects/${project.id}/notify-rules`);
  await expect(page.getByRole("heading", { name: "Bildirim Kuralları" })).toBeVisible();
  await page.getByTestId("notify-digest").getByLabel("Size atanan adımlar ve işler").selectOption("daily");
  await expect(page.getByText("Özet tercihiniz kaydedildi.")).toBeVisible();

  const rules = page.getByTestId("notify-rules");
  await rules.getByLabel("Firma", { exact: true }).selectOption({ label: `Firma ${code}` });
  await rules.getByTestId("notify-rule-add").click();
  await expect(rules.getByTestId("notify-rule")).toHaveCount(1);

  const templates = page.getByTestId("notify-templates");
  await templates.getByLabel("Konu").fill("[{{project}}] İş: {{title}}");
  await templates.getByTestId("notify-template-save").click();
  await expect(templates.getByText("Şablon kaydedildi.")).toBeVisible();

  const channels = page.getByTestId("notify-channels");
  await channels.getByLabel("Ad", { exact: true }).fill(`Kanal ${code}`);
  await channels.getByLabel("Tür", { exact: true }).selectOption("slack");
  await channels.getByLabel("Adres").fill("https://hooks.slack.com/services/T0/B0/x");
  await channels.getByTestId("notify-channel-add").click();
  await expect(channels.getByTestId("notify-channel")).toHaveCount(1);
  await expect(channels.getByText("hooks.slack.com")).toBeVisible();

  // A dashboard's e-mail schedule.
  const d = await request.post(`/api/v1/projects/${project.id}/reports`, { data: { name: `Pano ${code}`, html: "<h1>x</h1>", queries: [], sharing: "project" } });
  expect(d.ok(), await d.text()).toBe(true);
  const rid = ((await d.json()) as { id: string }).id;
  await page.goto(`/projects/${project.id}/reports/${rid}`);
  await page.getByTestId("report-schedule").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("group", { name: "Alıcılar" }).getByRole("checkbox").first().check();
  await dialog.getByTestId("report-schedule-add").click();
  await expect(dialog.getByTestId("report-schedules")).toContainText("Haftalık (pazartesi)");
});
