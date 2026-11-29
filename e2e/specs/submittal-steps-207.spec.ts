import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("manage");

test("submittal item shows its Consultant → Designer → Client steps and the package follows its items", async ({ page, diagnostics }) => {
  void diagnostics;
  test.setTimeout(90_000);
  const { project } = await runState();
  const api = (p: string) => `/api/v1/projects/${project.id}${p}`;
  const stamp = Date.now().toString(36);
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { id: string };
  const steps = ["Müşavir", "Tasarımcı", "İdare"].map((name) => ({
    name, assignees: [{ type: "user", id: me.id }], rule: "any", days: 0, outcomes: ["approved", "revise_resubmit", "rejected"],
  }));
  const tpl = await page.request.post(api("/workflow-templates"), { data: { kind: "submittal", name: `E2E MTI ${stamp}`, steps } });
  expect(tpl.ok(), await tpl.text()).toBe(true);
  const tplId = ((await tpl.json()) as { id: string }).id;
  const types = (await (await page.request.get(api("/work-types"))).json()) as { id: string; key: string; defaultWorkflowTemplateId: string | null }[];
  const itemType = types.find((t) => t.key === "submittal-kalemi")!;
  const before = itemType.defaultWorkflowTemplateId;
  try {
    const set = await page.request.put(api(`/work-types/${itemType.id}`), { data: { defaultWorkflowTemplateId: tplId } });
    expect(set.ok(), await set.text()).toBe(true);
    const mk = async (typeKey: string, title: string, fields: Record<string, string>, parentWorkId?: string) => {
      const r = await page.request.post(api("/works"), { data: { typeKey, title, fields, ...(parentWorkId ? { parentWorkId } : {}) } });
      expect(r.ok(), await r.text()).toBe(true);
      return ((await r.json()) as { id: string }).id;
    };
    const pkg = await mk("submittal-paketi", `E2E paket ${stamp}`, { bolum: "05 12 00", disiplin: "S - Statik" });
    const item = await mk("submittal-kalemi", `E2E kalem ${stamp}`, { tur: "MOS - Malzeme Onay", disiplin: "S - Statik" }, pkg);
    const sub = await page.request.post(api(`/works/${pkg}/submit`), { data: {} });
    expect(sub.ok(), await sub.text()).toBe(true);

    await page.goto(`/projects/${project.id}/works/${item}?bolum=teknik-onaylar`);
    for (const name of ["Müşavir", "Tasarımcı", "İdare"]) await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 30_000 });

    await page.goto(`/projects/${project.id}/works?bolum=teknik-onaylar&q=${stamp}`);
    await expect(page.getByRole("row").filter({ hasText: `E2E paket ${stamp}` })).toContainText("İncelemede");
  } finally {
    await page.request.put(api(`/work-types/${itemType.id}`), { data: { defaultWorkflowTemplateId: before } });
  }
});
