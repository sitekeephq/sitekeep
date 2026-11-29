import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, issues, locationLinks, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { LocationMatcher, normLocationText, upgradeBcfIssueLocations } from "../../src/bcf/location-match.js";

describe("LocationMatcher", () => {
  const nodes = [
    { id: "hat", parentId: null, name: "Hat 1", code: "H1" },
    { id: "liman", parentId: "hat", name: "Liman İstasyonu", code: "LIM" },
    { id: "merkez", parentId: "hat", name: "Merkez İstasyonu", code: null },
    { id: "liman-peron", parentId: "liman", name: "Peron", code: null },
    { id: "merkez-peron", parentId: "merkez", name: "Peron", code: null },
  ];
  const m = new LocationMatcher(nodes);

  it("normalises case (Turkish I), spaces and punctuation", () => {
    expect(normLocationText("  LİMAN   istasyonu. ")).toBe("liman istasyonu");
    expect(normLocationText("Hat 1 > Liman İstasyonu")).toBe("hat 1/liman istasyonu");
    expect(m.match(["LIMAN İSTASYONU"])).toBe("liman");
    expect(m.match(["liman istasyonu"])).toBe("liman");
  });

  it("matches by code, code + name and path", () => {
    expect(m.match(["LIM"])).toBe("liman");
    expect(m.match(["LIM Liman İstasyonu"])).toBe("liman");
    expect(m.match(["Hat 1 / Liman İstasyonu"])).toBe("liman");
    expect(m.match(["Hat 1 / Merkez İstasyonu / Peron"])).toBe("merkez-peron");
  });

  it("ignores labels that name no place and picks the deepest of a chain", () => {
    expect(m.match(["Mekanik", "Liman İstasyonu"])).toBe("liman");
    expect(m.match(["Hat 1", "Liman İstasyonu"])).toBe("liman");
    expect(m.match(["Liman İstasyonu", "Peron"])).toBe("liman-peron");
  });

  it("refuses ambiguous matches", () => {
    expect(m.match(["Peron"])).toBeNull();
    expect(m.match(["Liman İstasyonu", "Merkez İstasyonu"])).toBeNull();
    expect(m.match(["Mekanik"])).toBeNull();
    expect(m.match([])).toBeNull();
    expect(new LocationMatcher([...nodes, { id: "dup", parentId: null, name: "Liman istasyonu", code: null }]).match(["Liman İstasyonu"])).toBeNull();
  });
});

const PW = "Sifre-1234567";
let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-bcfloc-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage) });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const GUIDS = ["7a000000-0000-4000-8000-000000000001", "7a000000-0000-4000-8000-000000000002", "7a000000-0000-4000-8000-000000000003"];

async function bcf(topics: { guid: string; title: string; labels: string[] }[]): Promise<Buffer> {
  const z = new JSZip();
  z.file("bcf.version", `<?xml version="1.0"?><Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`);
  for (const t of topics)
    z.file(
      `${t.guid}/markup.bcf`,
      `<?xml version="1.0" encoding="UTF-8"?>
<Markup><Topic Guid="${t.guid}" TopicType="Issue" TopicStatus="Open">
  <Title>${t.title}</Title>
  ${t.labels.map((l) => `<Labels>${l}</Labels>`).join("")}
  <CreationDate>2026-09-01T09:00:00Z</CreationDate><CreationAuthor>admin@7d.test</CreationAuthor>
  <Description>Konum etiketi: ${t.labels.join(", ")}</Description>
</Topic></Markup>`,
    );
  return z.generateAsync({ type: "nodebuffer" });
}

describe("BCF import sets the issue location from labels (#206)", () => {
  let cookie: string;
  let pid: string;
  let liman: string;

  const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => {
    const res = await app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, payload: payload as object });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const upload = async (data: Buffer) => {
    const form = new FormData();
    form.append("file", new Blob([data]), "liman.bcfzip");
    const req = new Request("http://x", { method: "POST", body: form });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${pid}/bcf/import`,
      headers: { cookie, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const locationOf = async (issueId: string) => {
    const r = await call("GET", `/projects/${pid}/location-links?kind=issue&targetId=${issueId}`);
    return (r.body as { locationId: string }[])[0]?.locationId ?? null;
  };

  beforeAll(async () => {
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "admin@7d.test", password: PW } });
    cookie = `cde_session=${login.cookies.find((c) => c.name === "cde_session")!.value}`;
    pid = (await call("POST", "/projects", { code: "LOC", name: "Konum" })).body.id;
    const hat = (await call("POST", `/projects/${pid}/locations`, { name: "Hat 1", code: "H1" })).body.id;
    liman = (await call("POST", `/projects/${pid}/locations`, { parentId: hat, name: "Liman İstasyonu" })).body.id;
    const merkez = (await call("POST", `/projects/${pid}/locations`, { parentId: hat, name: "Merkez İstasyonu" })).body.id;
    await call("POST", `/projects/${pid}/locations`, { parentId: liman, name: "Peron" });
    await call("POST", `/projects/${pid}/locations`, { parentId: merkez, name: "Peron" });
  });

  it("links an unambiguous label, keeps the label, leaves ambiguous ones empty", async () => {
    const res = await upload(
      await bcf([
        { guid: GUIDS[0]!, title: "Liman", labels: ["Mekanik", "LİMAN İSTASYONU"] },
        { guid: GUIDS[1]!, title: "Peron", labels: ["Peron"] },
      ]),
    );
    expect(res.created).toBe(2);
    const [a, b] = res.issues.map((i: { issueId: string }) => i.issueId);
    expect(await locationOf(a)).toBe(liman);
    expect(await locationOf(b)).toBeNull();
    const issue = (await call("GET", `/projects/${pid}/issues/${a}`)).body;
    expect(issue.labels).toEqual(["Mekanik", "LİMAN İSTASYONU"]);
  });

  it("startup upgrade fills only empty locations, once, and logs what it changed", async () => {
    // An issue imported before the import mapped locations: no link yet.
    const res = await upload(await bcf([{ guid: GUIDS[2]!, title: "Eski", labels: ["Liman İstasyonu"] }]));
    const old = res.issues[0].issueId as string;
    await handle.db.delete(locationLinks).where(and(eq(locationLinks.kind, "issue"), eq(locationLinks.targetId, old)));
    // An issue whose location a user chose differently stays as it is.
    const [first] = await handle.db.select().from(issues).where(eq(issues.guid, GUIDS[0]!));
    const merkezRow = (await call("GET", `/projects/${pid}/locations`)).body.find((l: { name: string }) => l.name === "Merkez İstasyonu");
    expect((await call("PUT", `/projects/${pid}/location-links`, { kind: "issue", targetId: first!.id, locationId: merkezRow.id })).status).toBe(200);

    const changes = await upgradeBcfIssueLocations(handle.db);
    expect(changes).toEqual([expect.objectContaining({ issueId: old, locationId: liman, labels: ["Liman İstasyonu"] })]);
    expect(await locationOf(old)).toBe(liman);
    expect(await locationOf(first!.id)).toBe(merkezRow.id);
    const logged = await handle.db.select().from(auditLog).where(and(eq(auditLog.action, "location.linked"), eq(auditLog.targetId, old)));
    expect(logged.at(-1)?.details).toMatchObject({ source: "bcf-labels-upgrade", locationId: liman });

    expect(await upgradeBcfIssueLocations(handle.db)).toEqual([]);
  });
});
