/**
 * Notification list (#207 P2, #189, #206): rows stored as key + parameters and rendered in the
 * reader's language (dates and enum labels too), older text-only rows as stored, project badge,
 * filters, paging, per-project unread counts and "mark all read" within a filter.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { NotificationDto } from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { notifications, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { dateParam, labelParam, msg, render, shortDate, type Msg } from "../../src/i18n/index.js";
import { notify } from "../../src/workflow/service.js";
import { renderMail, type NotificationEvent } from "../../src/workflow/notification-mail.js";

const PW = "Sifre-1234567";

describe("notification texts per reader", () => {
  it("renders date and outcome parameters in each language", () => {
    const due = msg("works:notifications.due", { date: dateParam("2026-12-01") });
    expect(render("tr", due)).toBe("Termin: 01.12.2026");
    expect(render("en", due)).toBe("Due: 01/12/2026");
    const decided = msg("works:notifications.decided", { number: "RFI-001", title: "Kolon", outcome: labelParam("outcome", "approved") });
    expect(render("en", decided)).toMatch(/^RFI-001 "Kolon": Approved$/);
    expect(render("tr", decided)).toMatch(/^RFI-001 "Kolon": Onaylandı$/);
    expect(shortDate("tr", "not a date")).toBe("not a date");
  });

  it("e-mails a date parameter in the recipient's language", () => {
    const title = msg("workflow:notifications.stepDueSoon", { review: "R-1", step: "Kontrol" });
    const body = msg("workflow:notifications.due", { date: dateParam("2026-12-01") });
    const event = (lang: string): NotificationEvent => ({
      kind: "review.due_soon",
      type: "due_soon",
      projectId: null,
      projectCode: "P1",
      link: null,
      url: null,
      dueDate: null,
      actorId: null,
      recipients: [],
      text: (l) => ({ title: render(l, title), body: render(l, body) }),
    });
    expect(renderMail("tr", event("tr")).text).toContain("01.12.2026");
    expect(renderMail("en", event("en")).text).toContain("01/12/2026");
  });
});

describe("notification list", () => {
  let handle: DbHandle;
  let app: FastifyInstance;
  let dataDir: string;
  let cookie: string;
  let userId: string;
  let p1: string;
  let p2: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "7dcde-notif-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dataDir, "storage"));
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
    const [u] = await handle.db
      .insert(users)
      .values({ email: "admin@notif.test", name: "Yönetici", passwordHash: await hashPassword(PW), isAdmin: true })
      .returning();
    userId = u!.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@notif.test", password: PW } });
    cookie = `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
    const mk = async (code: string) =>
      (await app.inject({ method: "POST", url: "/api/v1/projects", headers: { cookie }, payload: { code, name: `Proje ${code}` } })).json().id as string;
    p1 = await mk("NTA");
    p2 = await mk("NTB");
    const title = (n: number): Msg => msg("works:notifications.assigned", { number: `W-${n}`, title: "İş" });
    await notify(handle.db, [userId], { projectId: p1, kind: "work.assigned", title: title(1), link: `/projects/${p1}/works/x` });
    await notify(handle.db, [userId], { projectId: p1, kind: "review.overdue", title: title(2) });
    await notify(handle.db, [userId], { projectId: p2, kind: "work.assigned", title: title(3) });
    await notify(handle.db, [userId], { projectId: null, kind: "project_export", title: msg("portability:notifications.exportReady") });
    // A row written before translation keys (text only), and one whose key is no longer known.
    await handle.db.insert(notifications).values([
      { userId, projectId: p2, kind: "legacy", title: "Eski bildirim", body: "Eski gövde" },
      { userId, projectId: p2, kind: "module.gone", title: "Kaldırılan modül", message: { title: { key: "gone:notifications.x" } as unknown as Msg } },
    ]);
  });

  afterAll(async () => {
    await app.close();
    await handle.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const get = async (url: string, lang = "tr") => {
    const res = await app.inject({ method: "GET", url: `/api/v1${url}`, headers: { cookie, "x-sitekeep-language": lang } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };

  it("renders each row in the reader's language with its project", async () => {
    const tr = (await get("/notifications")) as NotificationDto[];
    const en = (await get("/notifications", "en")) as NotificationDto[];
    expect(tr.find((n) => n.title.startsWith("W-3"))!.title).toBe('W-3 "İş" size atandı');
    expect(en.find((n) => n.title.startsWith("W-3"))!.title).toBe('W-3 "İş" has been assigned to you');
    const w3 = en.find((n) => n.title.startsWith("W-3"))!;
    expect([w3.projectCode, w3.projectName]).toEqual(["NTB", "Proje NTB"]);
    expect(en.find((n) => n.kind === "project_export")!.projectCode).toBeNull();
  });

  it("keeps the stored text of older rows and of unknown keys", async () => {
    const en = (await get("/notifications", "en")) as NotificationDto[];
    expect(en.find((n) => n.kind === "legacy")).toMatchObject({ title: "Eski bildirim", body: "Eski gövde" });
    expect(en.find((n) => n.kind === "module.gone")!.title).toBe("Kaldırılan modül");
  });

  it("filters by project, type and state and pages", async () => {
    expect((await get(`/notifications?project=${p1}`)).length).toBe(2);
    expect((await get("/notifications?project=none")).map((n: NotificationDto) => n.kind)).toEqual(["project_export"]);
    expect((await get("/notifications?type=assigned")).length).toBe(2);
    expect((await get("/notifications?type=overdue")).map((n: NotificationDto) => n.kind)).toEqual(["review.overdue"]);
    expect((await get("/notifications?type=other")).length).toBe(3);
    const page1 = (await get("/notifications?limit=4")) as NotificationDto[];
    const page2 = (await get("/notifications?limit=4&offset=4")) as NotificationDto[];
    expect(page1.length).toBe(4);
    expect(page2.length).toBe(2);
    expect(new Set([...page1, ...page2].map((n) => n.id)).size).toBe(6);
    const bad = await app.inject({ method: "GET", url: "/api/v1/notifications?type=nope", headers: { cookie } });
    expect(bad.statusCode).toBe(400);
  });

  it("counts unread per project and marks read within a filter", async () => {
    const counts = await get("/notifications/count?byProject=1");
    expect(counts.unread).toBe(6);
    expect(counts.byProject.find((c: { projectCode: string }) => c.projectCode === "NTB").unread).toBe(3);
    expect((await get("/notifications/count")).byProject).toBeUndefined();
    const res = await app.inject({ method: "POST", url: `/api/v1/notifications/read-all?project=${p2}`, headers: { cookie } });
    expect(res.json().marked).toBe(3);
    expect((await get("/notifications/count")).unread).toBe(3);
    expect((await get("/notifications?state=read")).length).toBe(3);
    expect((await get("/notifications?state=unread")).length).toBe(3);
    expect((await get("/notifications?unread=1")).length).toBe(3);
    const rows = await handle.db.select().from(notifications).where(eq(notifications.projectId, p1));
    expect(rows.every((r) => !r.readAt)).toBe(true);
  });
});
