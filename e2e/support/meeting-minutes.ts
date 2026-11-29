/** Meeting minutes specs (#207, Manage ≥ 0.7.0): a meeting with two members and one external attendee. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "./fixtures";

/** Manage with attendance and minutes publishing (0.7.0+). */
export function manageHasMinutesPublishing(): boolean {
  const file = path.resolve(__dirname, "../../node_modules/@sitekeephq/sitekeep-ee-manage/package.json");
  if (!existsSync(file)) return false;
  const [maj, min] = (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version.split(".").map(Number);
  return maj! > 0 || min! >= 7;
}

export async function seedMeeting(request: APIRequestContext, projectId: string) {
  const s = randomUUID().slice(0, 6);
  const email = `katilimci-${s}@e2e.test`;
  const u = await request.post("/api/v1/users", { data: { email, name: `Katılımcı ${s}`, password: "Copper-Lantern!Ridge#2026" } });
  expect(u.ok(), await u.text()).toBe(true);
  const userId = ((await u.json()) as { id: string }).id;
  expect((await request.post(`/api/v1/projects/${projectId}/members`, { data: { email } })).ok()).toBe(true);
  const m = await request.post(`/api/v1/projects/${projectId}/works`, { data: { typeKey: "toplanti", title: `E2E toplantı ${s}`, fields: { tur: "Koordinasyon", tarih: "2026-11-30" } } });
  expect(m.ok(), await m.text()).toBe(true);
  const id = ((await m.json()) as { id: string }).id;
  const save = await request.put(`/api/v1/projects/${projectId}/works/${id}/meeting`, {
    data: { attendees: [{ userId, present: true }, { name: "Dış Danışman", companyText: "ABC", present: true }] },
  });
  expect(save.ok(), await save.text()).toBe(true);
  const min = await request.put(`/api/v1/projects/${projectId}/works/${id}/minutes`, { data: { items: [{ konu: "Kalıp çizimi" }] } });
  expect(min.ok(), await min.text()).toBe(true);
  return { id, userId, name: `Katılımcı ${s}` };
}
