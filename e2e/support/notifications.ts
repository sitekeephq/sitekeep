/**
 * Notifications for the admin account (notifications specs): a second person, member of two new
 * projects, assigns a transmittal to the admin in each, so the admin gets one "work.assigned" per project.
 * Transmittals are part of SiteKeep Community; actions and meetings need the Enterprise module Manage.
 */
import { randomUUID } from "node:crypto";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { expect } from "./fixtures";

async function ok<T>(r: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }, action: string): Promise<T> {
  if (!r.ok()) throw new Error(`${action} failed (${r.status()}): ${await r.text()}`);
  return r.json();
}

export interface SeededNotifications {
  projects: { id: string; code: string; name: string }[];
  /** Title of each work (index = project). */
  titles: string[];
}

export async function seedNotifications(admin: APIRequestContext, baseURL: string): Promise<SeededNotifications> {
  const s = randomUUID().slice(0, 5).toUpperCase();
  const me = await ok<{ id: string }>(await admin.get("/api/v1/auth/me"), "me");
  const email = `bildiren-${s.toLowerCase()}@e2e.test`;
  const password = "Copper-Lantern!Ridge#2026";
  await ok(await admin.post("/api/v1/users", { data: { email, name: `Bildiren ${s}`, password } }), "user");
  const projects = [];
  for (const code of [`NA${s}`, `NB${s}`]) {
    const p = await ok<{ id: string }>(await admin.post("/api/v1/projects", { data: { code, name: `Bildirim ${code}` } }), "project");
    await ok(await admin.post(`/api/v1/projects/${p.id}/members`, { data: { email } }), "member");
    projects.push({ id: p.id, code, name: `Bildirim ${code}` });
  }
  const other = await playwrightRequest.newContext({ baseURL });
  try {
    await ok(await other.post("/api/v1/auth/login", { data: { email, password } }), "login");
    const titles: string[] = [];
    for (const p of projects) {
      const title = `Kontrol ${p.code}`;
      await ok(await other.post(`/api/v1/projects/${p.id}/works`, { data: { typeKey: "transmittal", title, fields: { amac: "bilgi" }, assigneeUserId: me.id } }), "work");
      titles.push(title);
    }
    return { projects, titles };
  } finally {
    await other.dispose();
  }
}

export { expect };
