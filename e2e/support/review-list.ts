/**
 * Review list specs (#207): two reviews in the shared e2e project — one waiting for the admin, one
 * waiting for another member — each with its own template, so search, "Bana Atanan" and the filters
 * have something to tell apart.
 */
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";

async function ok<T>(r: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }, action: string): Promise<T> {
  if (!r.ok()) throw new Error(`${action} failed (${r.status()}): ${await r.text()}`);
  return r.json();
}

export interface SeededReviewList {
  mine: string;
  other: string;
  otherTemplate: string;
}

async function upload(request: APIRequestContext, projectId: string, folderId: string, name: string): Promise<string> {
  await ok(
    await request.post(`/api/v1/projects/${projectId}/folders/${folderId}/files`, {
      multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(`${name}\n`, "utf8") } },
    }),
    "upload",
  );
  const contents = await ok<{ files: { name: string; latest: { id: string } }[] }>(
    await request.get(`/api/v1/projects/${projectId}/folders/${folderId}/contents`),
    "contents",
  );
  const id = contents.files.find((f) => f.name === name)?.latest.id;
  if (!id) throw new Error(`${name} not listed`);
  return id;
}

export async function seedReviewList(request: APIRequestContext, projectId: string, folderId: string): Promise<SeededReviewList> {
  const s = randomUUID().slice(0, 6);
  const me = await ok<{ id: string }>(await request.get("/api/v1/auth/me"), "me");
  const email = `inceleyen-${s}@e2e.test`;
  const other = await ok<{ id: string }>(
    await request.post("/api/v1/users", { data: { email, name: `İnceleyen ${s}`, password: "Copper-Lantern!Ridge#2026" } }),
    "user",
  );
  await ok(await request.post(`/api/v1/projects/${projectId}/members`, { data: { email } }), "member");
  const make = async (name: string, template: string, assignee: string) => {
    const tpl = await ok<{ id: string }>(
      await request.post(`/api/v1/projects/${projectId}/workflow-templates`, {
        data: {
          kind: "review",
          name: template,
          steps: [{ name: "Kontrol", assignees: [{ type: "user", id: assignee }], rule: "any", days: 3, outcomes: ["approved", "approved_with_comments"] }],
        },
      }),
      "template",
    );
    const versionId = await upload(request, projectId, folderId, `liste-${name.toLowerCase().replace(/\s+/g, "-")}-${s}.txt`);
    await ok(await request.post(`/api/v1/projects/${projectId}/reviews`, { data: { name, templateId: tpl.id, versionIds: [versionId] } }), "review");
  };
  const mine = `Cephe Paftaları ${s}`;
  const otherName = `Zemin Raporu ${s}`;
  const otherTemplate = `Dış inceleme ${s}`;
  await make(mine, `Hızlı kontrol ${s}`, me.id);
  await make(otherName, otherTemplate, other.id);
  return { mine, other: otherName, otherTemplate };
}
