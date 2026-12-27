// Planning 0.8.2 (demo-video findings): critical flags for versions that arrive without them, and
// SiteKeep's own XER export read back as a new version (codes and order kept, project currency).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../src/app/build-app.js";
import { hashPassword } from "../../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../../src/db/index.js";
import { users } from "../../../src/db/schema.js";
import { JobQueue } from "../../../src/jobs/queue.js";
import { LocalStorage } from "../../../src/core/platform/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CSV = readFileSync(path.join(here, "../../fixtures", "schedule.csv"));
const PW = "Sifre-1234567";

type Rows = Record<string, string>[];
function xer(tables: Record<string, Rows>) {
  const out = ["ERMHDR\t19.12\t2026-12-01\tProject\tADMIN\tadmin\tdb\tProject Management\tUSD"];
  for (const [name, rows] of Object.entries(tables)) {
    const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    out.push(`%T\t${name}`, `%F\t${fields.join("\t")}`, ...rows.map((r) => `%R\t${fields.map((f) => r[f] ?? "").join("\t")}`));
  }
  out.push("%E");
  return Buffer.from(out.join("\r\n"), "utf8");
}

/** A → B → C chain plus a short side task D (float): no float, no driving-path flag, as many exports are. */
function bare() {
  const task = (id: string, code: string, start: string, end: string, hours: string) => ({
    task_id: id, proj_id: "1", task_code: code, task_name: code, task_type: "TT_Task", status_code: "TK_NotStart",
    target_start_date: `${start} 08:00`, target_end_date: `${end} 17:00`, target_drtn_hr_cnt: hours,
  });
  return xer({
    PROJECT: [{ proj_id: "1", proj_short_name: "BARE", last_recalc_date: "2027-01-04 08:00" }],
    TASK: [
      task("1", "A", "2027-01-04", "2027-01-08", "40"),
      task("2", "B", "2027-01-11", "2027-01-15", "40"),
      task("3", "C", "2027-01-18", "2027-01-22", "40"),
      task("4", "D", "2027-01-04", "2027-01-05", "16"),
    ],
    TASKPRED: [
      { task_pred_id: "1", task_id: "2", pred_task_id: "1", proj_id: "1", pred_proj_id: "1", pred_type: "PR_FS", lag_hr_cnt: "0" },
      { task_pred_id: "2", task_id: "3", pred_task_id: "2", proj_id: "1", pred_proj_id: "1", pred_type: "PR_FS", lag_hr_cnt: "0" },
      { task_pred_id: "3", task_id: "4", pred_task_id: "1", proj_id: "1", pred_proj_id: "1", pred_type: "PR_FS", lag_hr_cnt: "0" },
    ],
  });
}

describe("Planning demo-video fixes", () => {
  let handle: DbHandle;
  let app: FastifyInstance;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-video-fixes-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dataDir, "storage"));
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), secretKey: Buffer.alloc(32, 7) });
    await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
  });

  afterAll(async () => {
    await app.close();
    await handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function login(email: string) {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
    expect(res.statusCode, res.body).toBe(200);
    return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
  }

  function client(cookie: string) {
    const call = async (method: string, url: string, payload?: unknown) => {
      const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie, "accept-language": "en" }, payload: payload as object });
      return { status: res.statusCode, body: res.body && res.headers["content-type"]?.toString().includes("json") ? res.json() : null, raw: res.rawPayload };
    };
    return {
      get: (u: string) => call("GET", u),
      post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
      put: (u: string, p: unknown) => call("PUT", u, p),
      upload: async (url: string, name: string, data: Buffer, fields: Record<string, string> = {}) => {
        const form = new FormData();
        for (const [k, v] of Object.entries(fields)) form.append(k, v);
        form.append("file", new Blob([data]), name);
        const req = new Request("http://x", { method: "POST", body: form });
        const res = await app.inject({
          method: "POST",
          url: `/api/v1${url}`,
          headers: { cookie, "accept-language": "en", "content-type": req.headers.get("content-type")! },
          payload: Buffer.from(await req.arrayBuffer()),
        });
        return { status: res.statusCode, body: res.json() };
      },
    };
  }

  let admin: ReturnType<typeof client>;
  let pid: string;
  type Act = { code: string; critical: boolean; summary: boolean };
  const activities = async (sid: string, q = "") => (await admin.get(`/projects/${pid}/schedules/${sid}/activities${q}`)).body as Act[];

  it("sets up a project", async () => {
    admin = client(await login("admin@7d.test"));
    pid = (await admin.post("/projects", { code: "FIX", name: "Video fixes" })).body.id;
  });

  it("flags critical activities of an import without float data, in every later version", async () => {
    const v1 = await admin.upload(`/projects/${pid}/schedules`, "bare.xer", bare());
    expect(v1.status, JSON.stringify(v1.body)).toBe(200);
    expect((await activities(v1.body.id, "?critical=1")).map((a) => a.code).sort()).toEqual(["A", "B", "C"]);
    // A new version of the same programme (file again, copy) has them too.
    const v2 = await admin.upload(`/projects/${pid}/schedules`, "bare.xer", bare(), { seriesId: v1.body.id });
    expect(v2.status, JSON.stringify(v2.body)).toBe(200);
    expect(v2.body.version).toBe(2);
    expect((await activities(v2.body.id, "?critical=1")).map((a) => a.code).sort()).toEqual(["A", "B", "C"]);
    const v3 = await admin.post(`/projects/${pid}/schedules/${v2.body.id}/versions`, {});
    expect(v3.status, JSON.stringify(v3.body)).toBe(200);
    expect((await activities(v3.body.id, "?critical=1")).map((a) => a.code).sort()).toEqual(["A", "B", "C"]);
  });

  it("flags a stored version that has none when it is listed (data imported before 0.8.2)", async () => {
    const v1 = await admin.upload(`/projects/${pid}/schedules`, "bare2.xer", bare(), { name: "Old" });
    const { sql } = await import("drizzle-orm");
    await handle.db.execute(sql`update schedule_activities set critical = false where schedule_id = ${v1.body.id}`);
    expect((await activities(v1.body.id, "?critical=1")).map((a) => a.code).sort()).toEqual(["A", "B", "C"]);
  });

  it("round-trips SiteKeep's own XER export as a new version: codes and order kept, SiteKeep header", async () => {
    const base = await admin.upload(`/projects/${pid}/schedules`, "program.csv", CSV, { name: "Round trip" });
    expect(base.status, JSON.stringify(base.body)).toBe(200);
    const exp = await admin.get(`/projects/${pid}/schedules/${base.body.id}/export?format=xer`);
    expect(exp.status).toBe(200);
    const text = exp.raw.toString("utf8");
    const header = text.split("\r\n")[0]!.split("\t");
    expect(header[5]).toBe("SiteKeep");
    expect(text).not.toContain("7D CDE");
    expect(header.at(-1)).toMatch(/^[A-Z]{3}$/);
    const next = await admin.upload(`/projects/${pid}/schedules`, "export.xer", exp.raw, { seriesId: base.body.id });
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expect(next.body).toMatchObject({ seriesId: base.body.seriesId, version: 2 });
    const before = (await activities(base.body.id)).map((a) => `${a.summary ? "S" : "T"}:${a.code}`);
    const after = (await activities(next.body.id)).map((a) => `${a.summary ? "S" : "T"}:${a.code}`);
    expect(after).toEqual(before);
  });
});
