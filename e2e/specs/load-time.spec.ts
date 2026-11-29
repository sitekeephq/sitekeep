import type { Page, Request } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

/**
 * Load time (#206): a direct project URL starts from one script, shows the skeleton at once, loads
 * only the page it shows (not the 3D viewer, the CAD viewer or every other page), and the hashed
 * assets come pre-compressed with a one-year cache.
 */

function scripts(page: Page): Request[] {
  const list: Request[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "script" && new URL(r.url()).pathname.startsWith("/assets/")) list.push(r);
  });
  return list;
}

test("a direct URL loads the shell and that page only", async ({ page }) => {
  const { project } = await runState();
  const seen = scripts(page);
  await page.goto(`/projects/${project.id}/files`, { waitUntil: "commit" });
  // index.html paints the skeleton before any script runs.
  await expect(page.locator(".boot, .sk-page, .app .main").first()).toBeVisible();
  await expect(page.locator(".app .main")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const names = seen.map((r) => new URL(r.url()).pathname.split("/").pop()!);
  expect(names.some((n) => n.startsWith("DocsPage-")), names.join(", ")).toBe(true);
  // The model viewer and the CAD viewer are other pages' code.
  expect(names.filter((n) => /^(Viewer|CadViewer)-/.test(n))).toEqual([]);

  // Moving to another page fetches its chunk (or uses the one prefetched after the first paint).
  await page.goto(`/projects/${project.id}/issues`);
  await expect(page.locator(".app .main .sk-page")).toHaveCount(0);
  await expect(page.locator(".app .main h1").first()).toBeVisible();
});

test("hashed assets are cached for a year and sent compressed; index.html is not cached", async ({ page, request }) => {
  const res = await request.get("/");
  expect(res.headers()["cache-control"]).toBe("no-cache");
  const html = await res.text();
  // The start-up script (vite.config.ts: one "app" chunk for the first screen).
  const entry = /src="(\/assets\/(?:index|app)-[^"]+\.js)"/.exec(html);
  expect(entry, html).not.toBeNull();
  const js = await request.get(entry![1]!, { headers: { "accept-encoding": "br, gzip" } });
  expect(js.status()).toBe(200);
  expect(js.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(js.headers()["content-encoding"]).toBe("br");
  void page;
});
