/**
 * The card chat apps show for a pasted link (docs/features/DOCUMENT_SHARING.md#link-preview): index.html's
 * generic tags, and for /share a generic "files were shared with you" card with an absolute og:image. Nothing
 * about a link goes in (the token is in the fragment, which is never sent).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { SHARE_CARD_IMAGE, isSharePath, withShareCard } from "../../src/app/open-graph.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, "../../../web");
const INDEX = readFileSync(path.join(WEB, "index.html"), "utf8");

const meta = (html: string, key: string) => {
  const m = new RegExp(`<meta (?:property|name)="${key.replace(/[:.]/g, "\\$&")}" content="([^"]*)"`).exec(html);
  return m?.[1] ?? null;
};
const count = (html: string, key: string) => html.split(`"${key}"`).length - 1;

describe("the share card", () => {
  it("ships a 1200 × 630 PNG with the web app", () => {
    const png = readFileSync(path.join(WEB, "public", SHARE_CARD_IMAGE));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });

  it("index.html has generic tags of its own", () => {
    expect(meta(INDEX, "og:site_name")).toBe("SiteKeep");
    expect(meta(INDEX, "og:title")).toBe("SiteKeep");
  });

  it("replaces them with the generic shared-files card, absolute image, in the reader's language", () => {
    const en = withShareCard(INDEX, "https://cde.example.com/", "en");
    expect(meta(en, "og:title")).toBe("SiteKeep – Shared files");
    expect(meta(en, "og:image")).toBe("https://cde.example.com/brand/sitekeep-og.png");
    expect(meta(en, "twitter:image")).toBe("https://cde.example.com/brand/sitekeep-og.png");
    expect(meta(en, "twitter:card")).toBe("summary_large_image");
    expect(meta(en, "og:url")).toBe("https://cde.example.com/share");
    expect(meta(en, "og:image:width")).toBe("1200");
    // Each tag once (index.html's own are taken out), the app's script and the rest untouched.
    for (const k of ["og:title", "og:description", "og:image", "twitter:card", "description"]) expect(count(en, k), k).toBe(1);
    expect(en).toContain('src="/src/main.tsx"');
    expect(en).toContain("<title>SiteKeep – Shared files</title>");
    const tr = withShareCard(INDEX, "https://cde.example.com", "tr");
    expect(meta(tr, "og:title")).toBe("SiteKeep – Size dosya paylaşıldı");
  });

  it("knows the share page's path", () => {
    expect(isSharePath("/share")).toBe(true);
    expect(isSharePath("/share?x=1")).toBe(true);
    expect(isSharePath("/shares")).toBe(false);
    expect(isSharePath("/projects/x/share")).toBe(false);
  });
});

describe("serving index.html", () => {
  let dir: string;
  let handle: DbHandle;
  let app: FastifyInstance;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sitekeep-og-"));
    const web = path.join(dir, "web");
    mkdirSync(web, { recursive: true });
    writeFileSync(path.join(web, "index.html"), INDEX);
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dir, "storage"));
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), webDist: web, oauth: { publicUrl: "https://app.sitekeep.test" } });
  });

  afterAll(async () => {
    await app.close();
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("/share gets the card, with the image on the public address; other pages keep the generic tags", async () => {
    const res = await app.inject({ method: "GET", url: "/share", headers: { "user-agent": "WhatsApp/2.23", "accept-language": "tr-TR,tr;q=0.9" } });
    expect(res.statusCode).toBe(200);
    expect(meta(res.body, "og:title")).toBe("SiteKeep – Size dosya paylaşıldı");
    expect(meta(res.body, "og:image")).toBe("https://app.sitekeep.test/brand/sitekeep-og.png");
    expect(res.body).toMatch(/<script nonce="[^"]+" type="module"/);
    const home = await app.inject({ method: "GET", url: "/projects" });
    expect(meta(home.body, "og:title")).toBe("SiteKeep");
    expect(meta(home.body, "og:image")).toBeNull();
  });
});
