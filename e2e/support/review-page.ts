import { readFile } from "node:fs/promises";
import path from "node:path";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { runState } from "./fixtures";

/** Seeds for the review page specs (#207): two PDFs and a two-step review on its second step. */
const PDF = path.resolve(__dirname, "../fixtures/tiny.pdf");
const DXF = path.resolve(__dirname, "../fixtures/layers.dxf");

export async function json<T>(res: APIResponse, what: string): Promise<T> {
  if (!res.ok()) throw new Error(`${what} failed (${res.status()}): ${await res.text()}`);
  return (await res.json()) as T;
}

async function upload(request: APIRequestContext, projectId: string, folderId: string, name: string): Promise<string> {
  const dxf = name.endsWith(".dxf");
  await json(
    await request.post(`/api/v1/projects/${projectId}/folders/${folderId}/files`, {
      multipart: { file: { name, mimeType: dxf ? "image/vnd.dxf" : "application/pdf", buffer: await readFile(dxf ? DXF : PDF) } },
    }),
    "upload",
  );
  const contents = await json<{ files: { name: string; latest: { id: string } }[] }>(
    await request.get(`/api/v1/projects/${projectId}/folders/${folderId}/contents`),
    "contents",
  );
  return contents.files.find((f) => f.name === name)!.latest.id;
}

export async function seedTwoStepReview(request: APIRequestContext) {
  const { project } = await runState();
  const me = await json<{ id: string }>(await request.get("/api/v1/auth/me"), "me");
  const tag = Date.now().toString(36);
  const first = `e2e-rp-a-${tag}.pdf`;
  const extra = `e2e-rp-b-${tag}.pdf`;
  const v1 = await upload(request, project.id, project.rootFolderId, first);
  const v2 = await upload(request, project.id, project.rootFolderId, extra);
  const step = (name: string) => ({ name, assignees: [{ type: "user", id: me.id }], rule: "any", days: 3, outcomes: ["approved", "revise_resubmit"] });
  const template = await json<{ id: string }>(
    await request.post(`/api/v1/projects/${project.id}/workflow-templates`, {
      data: { kind: "review", name: `E2E review page ${tag}`, steps: [step("Kontrol"), step("Onay")] },
    }),
    "template",
  );
  const review = await json<{ id: string; files: { id: string }[] }>(
    await request.post(`/api/v1/projects/${project.id}/reviews`, { data: { name: `E2E İnceleme Sayfası ${tag}`, templateId: template.id, versionIds: [v1] } }),
    "start",
  );
  // The first step answers: the review is on its second step.
  await json(
    await request.post(`/api/v1/projects/${project.id}/reviews/${review.id}/submit`, {
      data: { stepIndex: 0, files: [{ reviewFileId: review.files[0]!.id, outcome: "approved" }] },
    }),
    "submit step 1",
  );
  return { project, review, first, extra, v1, v2 };
}


/** A one-step review of a DXF (layers.dxf): the drawing opens in a pane of the review page. */
export async function seedDxfReview(request: APIRequestContext) {
  const { project } = await runState();
  const me = await json<{ id: string }>(await request.get("/api/v1/auth/me"), "me");
  const tag = Date.now().toString(36);
  const name = `e2e-rp-plan-${tag}.dxf`;
  const v = await upload(request, project.id, project.rootFolderId, name);
  const template = await json<{ id: string }>(
    await request.post(`/api/v1/projects/${project.id}/workflow-templates`, {
      data: { kind: "review", name: `E2E review DXF ${tag}`, steps: [{ name: "Kontrol", assignees: [{ type: "user", id: me.id }], rule: "any", days: 3, outcomes: ["approved"] }] },
    }),
    "template",
  );
  const review = await json<{ id: string }>(
    await request.post(`/api/v1/projects/${project.id}/reviews`, { data: { name: `E2E DXF İnceleme ${tag}`, templateId: template.id, versionIds: [v] } }),
    "start",
  );
  return { project, review, name, v };
}
