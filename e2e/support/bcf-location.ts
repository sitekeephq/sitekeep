import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * #206: a BCF topic labelled with a location name gets that location on import. Sets up a project
 * with "Hat 1 / Liman İstasyonu", imports one topic labelled "Liman İstasyonu" and opens the issue.
 */
export async function importLabelledTopic(page: Page, request: APIRequestContext) {
  const suffix = Date.now().toString(36).slice(-5).toUpperCase();
  const project = (await (await request.post("/api/v1/projects", { data: { code: `BL${suffix}`, name: `BCF Konum ${suffix}` } })).json()) as { id: string };
  const hat = await (await request.post(`/api/v1/projects/${project.id}/locations`, { data: { name: "Hat 1" } })).json();
  const liman = await request.post(`/api/v1/projects/${project.id}/locations`, { data: { parentId: hat.id, name: "Liman İstasyonu" } });
  expect(liman.ok()).toBe(true);

  const guid = randomUUID();
  const zip = new JSZip();
  zip.file("bcf.version", `<?xml version="1.0"?><Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`);
  zip.file(
    `${guid}/markup.bcf`,
    `<?xml version="1.0" encoding="UTF-8"?>
<Markup><Topic Guid="${guid}" TopicType="Issue" TopicStatus="Open">
  <Title>Peron kenarı boşluk</Title><Labels>Liman İstasyonu</Labels>
  <CreationDate>2026-11-01T09:00:00Z</CreationDate><CreationAuthor>admin@7d.test</CreationAuthor>
</Topic></Markup>`,
  );
  const res = await request.post(`/api/v1/projects/${project.id}/bcf/import`, {
    multipart: { file: { name: "liman.bcfzip", mimeType: "application/zip", buffer: await zip.generateAsync({ type: "nodebuffer" }) } },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const issueId = ((await res.json()) as { issues: { issueId: string }[] }).issues[0]!.issueId;

  await page.goto(`/projects/${project.id}/issues/${issueId}`);
  const detail = page.locator("aside.panel.right");
  await expect(detail.getByRole("heading", { name: "Peron kenarı boşluk" })).toBeVisible();
  // The label stays, and Konum shows the matched location.
  await expect(detail.locator(".badge", { hasText: "Liman İstasyonu" })).toBeVisible();
  const select = detail.locator("label", { hasText: /^Konum$/ }).locator("xpath=following-sibling::select[1]");
  await expect(select.locator("option:checked")).toHaveText(/Liman İstasyonu/);
  return { detail };
}
