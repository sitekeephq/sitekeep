/**
 * Field 0.10.0 (#207 P2): weather for daily reports (off by default, Privacy Centre connection, cache
 * per project and day), company columns (labour by firm), form ↔ issue links both ways and form
 * photos in the Fotoğraflar gallery.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";

const PW = "Sifre-1234567";
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;
const realFetch = globalThis.fetch;
const weatherCalls: string[] = [];

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-forms-p2-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), secretKey: Buffer.alloc(32, 5) });
  await handle.db.insert(users).values({ email: "admin@p2.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  // Open-Meteo stand-in: only its hosts are answered here.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/open-meteo\.com/.test(url)) return realFetch(input, init);
    weatherCalls.push(url);
    if (url.includes("geocoding-api")) return Response.json({ results: [{ name: "Ankara", admin1: "Ankara", country: "Türkiye", latitude: 39.92, longitude: 32.85 }] });
    const day = new URL(url).searchParams.get("start_date");
    return Response.json({
      daily: {
        time: [day],
        weather_code: [61],
        temperature_2m_min: [3.2],
        temperature_2m_max: [9.8],
        precipitation_sum: [4.5],
        wind_speed_10m_max: [22.1],
      },
    });
  });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

function client(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  return {
    get: (u: string) => call("GET", u),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    upload: async (url: string, fields: Record<string, string>, file: { name: string; data: Buffer }) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      form.append("file", new Blob([file.data]), file.name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}
type Client = ReturnType<typeof client>;

const item = (schema: any, label: string) => schema.sections.flatMap((s: any) => s.items).find((i: any) => i.label === label);

describe("Field 0.10.0 (#207 P2)", () => {
  let admin: Client;
  let murat: Client;
  let pid: string;
  let gsr: any;
  let companyId: string;

  it("sets up a project, a company and the daily report template", async () => {
    admin = client(await login("admin@p2.test"));
    await admin.post("/users", { email: "murat@p2.test", name: "Murat", password: PW });
    pid = (await admin.post("/projects", { code: "GSRP", name: "Günlük" })).body.id;
    await admin.post(`/projects/${pid}/members`, { email: "murat@p2.test" });
    murat = client(await login("murat@p2.test"));
    companyId = (await admin.post("/companies", { name: "Acme İnşaat", projectId: pid })).body.id;
    await admin.post(`/projects/${pid}/companies`, { companyId });
    const t = await admin.post(`/projects/${pid}/form-templates/from-library`, { key: "gunluk-santiye-raporu" });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    gsr = t.body;
    expect(item(gsr.schema, "Hava Durumu").autoFill).toBe("weather.condition");
    expect(item(gsr.schema, "Personel").columns.find((c: any) => c.id === "firma").type).toBe("company");
  });

  it("declares the weather connection, off by default, and sends nothing while it is off", async () => {
    const conns = (await admin.get("/admin/privacy/connections")).body;
    const w = conns.find((c: any) => c.id === "weather");
    expect(w).toMatchObject({ kind: "module", enabled: false, toggleable: true });
    // The project's setting alone does not open the connection.
    const s = await admin.put(`/projects/${pid}/forms-weather`, { provider: "open-meteo", latitude: 39.92, longitude: 32.85, placeName: "Ankara" });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ provider: "open-meteo", connectionEnabled: false, canEdit: true });
    const f = await admin.post(`/projects/${pid}/forms`, { templateId: gsr.id, formDate: "2026-11-20" });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body.values[item(gsr.schema, "Hava Durumu").id]).toBeUndefined();
    expect((await admin.get(`/projects/${pid}/forms-weather/day?date=2026-11-20`)).body).toEqual({ day: null, reason: "connectionOff" });
    expect(weatherCalls).toHaveLength(0);
  });

  it("fills the weather items of a new daily report once the connection is on, one call per day", async () => {
    // Only project administrators change the setting; members read it.
    expect((await murat.put(`/projects/${pid}/forms-weather`, { provider: "none", latitude: null, longitude: null })).status).toBe(403);
    expect((await murat.get(`/projects/${pid}/forms-weather`)).body).toMatchObject({ provider: "open-meteo", canEdit: false });
    expect((await admin.put(`/projects/${pid}/forms-weather`, { provider: "open-meteo", latitude: 95, longitude: 32 })).status).toBe(400);
    expect((await admin.put("/admin/privacy/connections/weather", { enabled: true })).status).toBe(200);
    const places = await admin.get(`/projects/${pid}/forms-weather/places?q=Ankara`);
    expect(places.body[0]).toMatchObject({ name: "Ankara, Ankara, Türkiye", latitude: 39.92 });

    const day = new Date().toISOString().slice(0, 10);
    const f = await murat.post(`/projects/${pid}/forms`, { templateId: gsr.id, formDate: day });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body.values[item(gsr.schema, "Hava Durumu").id]).toBe("Yağmurlu");
    expect(f.body.values[item(gsr.schema, "En Düşük Sıcaklık").id]).toBe(3.2);
    expect(f.body.values[item(gsr.schema, "En Yüksek Sıcaklık").id]).toBe(9.8);
    expect(f.body.values[item(gsr.schema, "Yağış").id]).toBe(4.5);
    const forecastCalls = weatherCalls.filter((u) => u.includes("api.open-meteo.com/v1/forecast"));
    expect(forecastCalls).toHaveLength(1);
    expect(forecastCalls[0]).toContain("latitude=39.9200");

    // A typed answer stays; the day comes from the cache.
    const g = await murat.post(`/projects/${pid}/forms`, { templateId: gsr.id, formDate: day, values: { [item(gsr.schema, "En Düşük Sıcaklık").id]: -1 } });
    expect(g.body.values[item(gsr.schema, "En Düşük Sıcaklık").id]).toBe(-1);
    expect(g.body.values[item(gsr.schema, "En Yüksek Sıcaklık").id]).toBe(9.8);
    expect(weatherCalls.filter((u) => u.includes("/v1/forecast"))).toHaveLength(1);
    expect((await murat.get(`/projects/${pid}/forms-weather/day?date=${day}`)).body.day).toMatchObject({ condition: "rain", tempMax: 9.8 });
    // The call is in the outbound log under the connection.
    const log = (await admin.get("/admin/privacy/outbound?purpose=hava_durumu")).body;
    expect(log.rows.some((r: any) => r.connection === "weather" && r.host === "api.open-meteo.com")).toBe(true);
  });

  let formId: string;

  it("keeps labour rows by company: only the project's companies", async () => {
    const f = await murat.post(`/projects/${pid}/forms`, { templateId: gsr.id, formDate: "2026-11-21" });
    formId = f.body.id;
    const personel = item(gsr.schema, "Personel").id;
    const ok = await murat.patch(`/projects/${pid}/forms/${formId}`, { values: { ...f.body.values, [personel]: [{ firma: companyId, meslek: "Kalıpçı", sayi: 6 }] } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.values[personel][0].firma).toBe(companyId);
    const other = (await admin.post("/companies", { name: "Başka Firma" })).body.id;
    const bad = await murat.patch(`/projects/${pid}/forms/${formId}`, { values: { [personel]: [{ firma: other, sayi: 2 }] } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain("Personel");
    expect((await murat.patch(`/projects/${pid}/forms/${formId}`, { values: { [personel]: [{ firma: "Acme", sayi: 2 }] } })).status).toBe(400);
    const pdf = await app.inject({ method: "GET", url: `/api/v1/projects/${pid}/forms/${formId}/pdf`, headers: { cookie: await login("murat@p2.test") } });
    expect(pdf.statusCode).toBe(200);
  });

  it("links an issue opened from any item both ways", async () => {
    const it = item(gsr.schema, "Gelen Malzemeler");
    const r = await murat.post(`/projects/${pid}/forms/${formId}/items/${it.id}/issue`, { title: "Çimento eksik geldi" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = (await murat.get(`/projects/${pid}/forms/${formId}`)).body;
    expect(d.issueLinks.map((l: any) => l.issueId)).toContain(r.body.issueId);
    const back = await murat.get(`/projects/${pid}/issues/${r.body.issueId}/forms`);
    expect(back.status).toBe(200);
    expect(back.body).toEqual([
      { formId, number: d.number, name: "Günlük Şantiye Raporu", status: "draft", itemLabel: "Gelen Malzemeler", row: null, link: `/projects/${pid}/forms/${formId}` },
    ]);
  });

  it("shows form photos in the Fotoğraflar gallery with tags for the form's people", async () => {
    const photoItem = item(gsr.schema, "Günün Fotoğrafları");
    const up = await murat.upload(`/projects/${pid}/forms/${formId}/attachments`, { itemId: photoItem.id }, { name: "saha.jpg", data: JPEG });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const list = await admin.get(`/projects/${pid}/photos?source=form`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    const p = list.body.items[0];
    expect(p).toMatchObject({ key: `form:${up.body.id}`, source: "form", subtitle: "Günün Fotoğrafları", link: `/projects/${pid}/forms/${formId}`, canTag: true });
    expect(p.title).toContain("Günlük Şantiye Raporu");
    const img = await app.inject({ method: "GET", url: p.url, headers: { cookie: await login("murat@p2.test") } });
    expect(img.statusCode).toBe(200);
    expect((await murat.put(`/projects/${pid}/photos/tags`, { key: p.key, tags: ["kalıp"] })).body).toEqual({ key: p.key, tags: ["kalıp"] });
    expect((await admin.get(`/projects/${pid}/photos?tag=kalıp`)).body.items.map((x: any) => x.key)).toEqual([p.key]);
    // Another member who neither made nor holds the form sees it but cannot tag it.
    await admin.post("/users", { email: "ayse@p2.test", name: "Ayşe", password: PW });
    await admin.post(`/projects/${pid}/members`, { email: "ayse@p2.test" });
    const ayse = client(await login("ayse@p2.test"));
    expect((await ayse.get(`/projects/${pid}/photos?source=form`)).body.items[0].canTag).toBe(false);
    expect((await ayse.put(`/projects/${pid}/photos/tags`, { key: p.key, tags: [] })).status).toBe(403);
    expect((await ayse.put(`/projects/${pid}/photos/tags`, { key: "form:00000000-0000-4000-8000-000000000000", tags: [] })).status).toBe(404);
  });

  it("creates a form made offline once, whatever the resend", async () => {
    const headers = { cookie: await login("murat@p2.test"), "idempotency-key": "form-create:local-abc123" };
    const body = { templateId: gsr.id, formDate: "2026-11-22" };
    const a = await app.inject({ method: "POST", url: `/api/v1/projects/${pid}/forms`, headers, payload: body });
    const b = await app.inject({ method: "POST", url: `/api/v1/projects/${pid}/forms`, headers, payload: body });
    expect(a.statusCode).toBe(200);
    expect(b.json().id).toBe(a.json().id);
    expect(b.headers["idempotent-replayed"]).toBe("true");
  });
});
