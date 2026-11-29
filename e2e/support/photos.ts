/** Photos specs (#207): a new project with one issue photo and one image file. */
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "./fixtures";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

export async function seedPhotos(request: APIRequestContext) {
  const code = `FT${randomUUID().slice(0, 5).toUpperCase()}`;
  const p = await request.post("/api/v1/projects", { data: { code, name: `Fotoğraflar ${code}` } });
  expect(p.ok(), await p.text()).toBe(true);
  const project = (await p.json()) as { id: string; rootFolderId: string };
  const issue = (await (await request.post(`/api/v1/projects/${project.id}/issues`, { data: { title: `Çatlak ${code}` } })).json()) as { id: string; number: number };
  const ph = await request.post(`/api/v1/projects/${project.id}/issues/${issue.id}/photos`, { data: { dataUrl: `data:image/png;base64,${PNG.toString("base64")}` } });
  expect(ph.ok(), await ph.text()).toBe(true);
  const up = await request.post(`/api/v1/projects/${project.id}/folders/${project.rootFolderId}/files`, {
    multipart: { file: { name: `saha-${code}.png`, mimeType: "image/png", buffer: PNG } },
  });
  expect(up.ok(), await up.text()).toBe(true);
  return { project, issue, code };
}
