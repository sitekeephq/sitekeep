/**
 * Submittal resubmit specs (#207): a one-step template answered by the admin, a submittal item
 * submitted and sent back with "revise", so "Yeni Revizyon" is offered. Restores the type after.
 */
import type { APIRequestContext } from "@playwright/test";
import { expect } from "./fixtures";

export async function withRevisedSubmittal(request: APIRequestContext, projectId: string, run: (workId: string) => Promise<void>) {
  const api = (p: string) => `/api/v1/projects/${projectId}${p}`;
  const stamp = Date.now().toString(36);
  const me = (await (await request.get("/api/v1/auth/me")).json()) as { id: string };
  const tpl = await request.post(api("/workflow-templates"), {
    data: { kind: "submittal", name: `E2E tekrar ${stamp}`, steps: [{ name: "Müşavir", assignees: [{ type: "user", id: me.id }], rule: "any", days: 0, outcomes: ["approved", "revise_resubmit"] }] },
  });
  expect(tpl.ok(), await tpl.text()).toBe(true);
  const types = (await (await request.get(api("/work-types"))).json()) as { id: string; key: string; defaultWorkflowTemplateId: string | null }[];
  const itemType = types.find((t) => t.key === "submittal-kalemi")!;
  const before = itemType.defaultWorkflowTemplateId;
  try {
    expect((await request.put(api(`/work-types/${itemType.id}`), { data: { defaultWorkflowTemplateId: ((await tpl.json()) as { id: string }).id } })).ok()).toBe(true);
    const r = await request.post(api("/works"), { data: { typeKey: "submittal-kalemi", title: `E2E tekrar ${stamp}`, fields: { tur: "MOS - Malzeme Onay", disiplin: "S - Statik" } } });
    expect(r.ok(), await r.text()).toBe(true);
    const id = ((await r.json()) as { id: string }).id;
    expect((await request.post(api(`/works/${id}/submit`), { data: {} })).ok()).toBe(true);
    const w = (await (await request.get(api(`/works/${id}`))).json()) as { build: { workflow: { options: { kind: string; code: string }[] } } };
    const revise = w.build.workflow.options.find((o) => o.kind === "revise")!;
    const ans = await request.post(api(`/works/${id}/respond`), { data: { outcome: revise.code, stepIndex: 0 } });
    expect(ans.ok(), await ans.text()).toBe(true);
    await run(id);
  } finally {
    await request.put(api(`/work-types/${itemType.id}`), { data: { defaultWorkflowTemplateId: before } });
  }
}
