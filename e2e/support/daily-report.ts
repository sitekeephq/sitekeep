/** Daily report specs (#207, Field 0.10.0): a new project with a company, the library daily report and one form with a photo. */
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "./fixtures";

const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

async function ok<T>(res: Awaited<ReturnType<APIRequestContext["post"]>>): Promise<T> {
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as T;
}

export async function seedDailyReport(request: APIRequestContext) {
  const code = `GR${randomUUID().slice(0, 5).toUpperCase()}`;
  const project = await ok<{ id: string }>(await request.post("/api/v1/projects", { data: { code, name: `Günlük ${code}` } }));
  const companyName = `Acme ${code}`;
  const company = await ok<{ id: string }>(await request.post("/api/v1/companies", { data: { name: companyName, projectId: project.id } }));
  await ok(await request.post(`/api/v1/projects/${project.id}/companies`, { data: { companyId: company.id } }));
  const template = await ok<{ id: string; schema: { sections: { items: { id: string; label: string }[] }[] } }>(
    await request.post(`/api/v1/projects/${project.id}/form-templates/from-library`, { data: { key: "gunluk-santiye-raporu" } }),
  );
  const items = template.schema.sections.flatMap((s) => s.items);
  const photoItem = items.find((i) => i.label === "Günün Fotoğrafları")!;
  const form = await ok<{ id: string; number: string }>(await request.post(`/api/v1/projects/${project.id}/forms`, { data: { templateId: template.id } }));
  await ok(
    await request.post(`/api/v1/projects/${project.id}/forms/${form.id}/attachments`, {
      multipart: { itemId: photoItem.id, file: { name: "saha.jpg", mimeType: "image/jpeg", buffer: JPEG } },
    }),
  );
  return { project, form, companyName };
}
