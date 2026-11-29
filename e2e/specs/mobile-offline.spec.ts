import type { Page } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";

// These specs test the service worker itself (the config blocks it for the others).
test.use({ serviceWorkers: "allow" });

/**
 * Offline mode on a phone (#207 "Offline and mobile"): the app is installable (manifest, service
 * worker), opens again without a connection, keeps a new issue made offline in the queue and sends
 * it when the connection returns.
 */

async function serviceWorkerReady(page: Page) {
  await page.waitForFunction(async () => {
    if (!("serviceWorker" in navigator)) return false;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg?.active?.state === "activated" && !!navigator.serviceWorker.controller;
  }, undefined, { timeout: 30_000 });
}

test.setTimeout(120_000);

test("an issue made offline is queued and sent when the connection returns", async ({ page: first, context, request }) => {
  const { project } = await runState();
  const title = `Çevrimdışı sorun ${Date.now()}`;
  const url = `/projects/${project.id}/issues`;

  // Installable: the manifest names the app and its icons.
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));

  await first.goto(url);
  await expect(first.getByRole("button", { name: "+ Yeni Sorun", exact: true })).toBeVisible();
  await serviceWorkerReady(first);
  // A page opened while the worker runs: it keeps the shell and this user's answers.
  const online = await context.newPage();
  // A page opened right after the first registration is not always controlled yet: open it again then.
  await expect
    .poll(
      async () => {
        await online.goto(url);
        return online.evaluate(() => !!navigator.serviceWorker.controller);
      },
      { timeout: 30_000, intervals: [500, 1000, 2000] },
    )
    .toBe(true);
  await expect(online.getByRole("button", { name: "+ Yeni Sorun", exact: true })).toBeVisible();
  await online.waitForLoadState("networkidle");
  // The worker writes its caches after answering: wait until this user's session answer is kept.
  await expect
    .poll(
      () =>
        online.evaluate(async () => {
          const keys: string[] = [];
          for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) keys.push(`${k} ${new URL(r.url).pathname}`);
          return keys.filter((k) => k.includes("/api/") || k.includes("__")).join("\n");
        }),
      { timeout: 15_000 },
    )
    .toContain("/api/v1/auth/me");
  await online.close();
  await first.close();

  await context.setOffline(true);
  // Opens again without a connection: the app shell and the answers seen before come from the worker.
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByRole("button", { name: "+ Yeni Sorun", exact: true })).toBeVisible({ timeout: 45_000 });
  const indicator = page.getByTestId("offline-indicator");
  await expect(indicator).toContainText("Çevrimdışı");

  await page.getByRole("button", { name: "+ Yeni Sorun", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Yeni Sorun" });
  await dialog.getByLabel("Başlık").fill(title);
  await dialog.getByRole("button", { name: "Oluştur" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(indicator).toContainText("1");

  // The sync screen lists it.
  await indicator.click();
  await expect(page.getByRole("heading", { name: "Eşitleme" })).toBeVisible();
  const item = page.getByTestId("sync-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(title);
  await expect(item).toContainText("Bekliyor");

  // Back online: the queue is sent by itself, once.
  await context.setOffline(false);
  await expect(page.getByTestId("sync-item")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText("Gönderilmeyi bekleyen bir şey yok.")).toBeVisible();
  const issues = (await (await request.get(`/api/v1/projects/${project.id}/issues`)).json()) as { title: string }[];
  expect(issues.filter((i) => i.title === title)).toHaveLength(1);

  await page.goto(url);
  await expect(page.getByText(title).first()).toBeVisible();
});
