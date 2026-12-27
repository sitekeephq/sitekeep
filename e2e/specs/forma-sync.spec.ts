import type { Page, Route } from "@playwright/test";
import { test, expect, runState } from "../support/fixtures";
import { needsModules } from "../support/modules";

needsModules("connect");

/**
 * Proje → Forma Eşitleme. The e2e server runs without Autodesk (launch.mjs), so the first test
 * checks the real "not configured" state; the others answer the Autodesk endpoints in the browser
 * to walk Hepsini Getir (step by step, İptal) and Seçerek Getir → files. The sync and download
 * jobs themselves are covered by apps/server/test/integrations/autodesk-*.test.ts.
 */

const SHOTS = process.env.E2E_SHOTS;
const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

function connection(projectId: string) {
  return {
    id: "c-1",
    projectId,
    externalHubId: "b.hub",
    externalProjectId: "b.acc-1",
    externalProjectName: "Örnek Metro Hattı",
    authorizedEmail: "bim@7d.test",
    scopes: ["data:read"],
    enabled: true,
    intervalMinutes: 30,
    status: "ready",
    lastSyncStartedAt: null,
    lastSyncCompletedAt: "2026-11-01T08:00:00.000Z",
    nextSyncAt: "2026-11-01T08:30:00.000Z",
    lastError: null,
    counts: { issue: 17, review: 4, rfi: 2, form: 9 },
    syncKinds: ["issue", "review", "form", "rfi", "submittal", "location", "user"],
    connected: true,
    authorizedAt: "2026-11-01T07:55:00.000Z",
    createdAt: "2026-11-01T07:55:00.000Z",
  };
}

const file = (over: Record<string, unknown>) => ({
  versionNumber: 1,
  size: 2048,
  updatedAt: "2026-10-30T10:00:00Z",
  fileType: "pdf",
  downloadable: true,
  imported: null,
  ...over,
});

const KINDS = ["issue", "review", "form", "rfi", "submittal", "location", "user"];

/** A record sync: queued until Hepsini Getir, then running on its third step until İptal. */
function syncRun(state: "none" | "running" | "cancelled") {
  if (state === "none") return null;
  const steps = KINDS.map((kind, i) => ({
    kind,
    state: i < 2 ? "done" : i === 2 ? (state === "running" ? "running" : "cancelled") : state === "running" ? "waiting" : "cancelled",
    count: i < 2 ? 5 : null,
    // Connect 0.6.0: what the run wrote vs. what was already up to date.
    changed: i < 2 ? 1 : null,
    unchanged: i < 2 ? 4 : null,
  }));
  return {
    id: "run-1",
    status: state,
    trigger: "manual",
    error: null,
    createdAt: "2026-11-01T09:00:00.000Z",
    startedAt: "2026-11-01T09:00:01.000Z",
    finishedAt: state === "cancelled" ? "2026-11-01T09:00:09.000Z" : null,
    steps,
    projectStep: state === "running" ? "waiting" : "cancelled",
    percent: 25,
  };
}

async function fakeAutodesk(page: Page, projectId: string) {
  const posted: unknown[] = [];
  const brought: unknown[] = [];
  let sync: "none" | "running" | "cancelled" = "none";
  const base = `**/api/v1/projects/${projectId}/integrations/autodesk`;
  await page.route(base, (route) => json(route, { configured: true, callbackUrl: "https://cde.test/cb", connections: [connection(projectId)] }));
  await page.route(`${base}/c-1/progress`, (route) => json(route, { run: syncRun(sync) }));
  await page.route(`${base}/c-1/records`, (route) => {
    if (route.request().method() === "POST") {
      brought.push(route.request().postDataJSON());
      sync = "running";
      return json(route, { queued: true, connection: connection(projectId) });
    }
    return json(route, KINDS.map((kind) => ({ kind, selected: true, inAcc: 3, inCde: 3 })));
  });
  await page.route(`${base}/c-1/sync/cancel`, (route) => {
    sync = "cancelled";
    return json(route, { cancelled: true });
  });
  await page.route(`${base}/c-1/docs*`, (route) => {
    const folder = new URL(route.request().url()).searchParams.get("folder");
    if (!folder) return json(route, { folderId: null, folders: [{ id: "urn:top", name: "Project Files", updatedAt: null }], files: [] });
    return json(route, {
      folderId: folder,
      folders: [],
      files: [
        file({ itemId: "i-1", versionId: "v-1", name: "Kesit_AA.pdf" }),
        file({ itemId: "i-2", versionId: "v-2", name: "Plan_01.pdf", versionNumber: 3, imported: { fileId: "f-2", versionNumber: 2 } }),
        file({ itemId: "i-3", versionId: "v-3", name: "Merkez.rvt", downloadable: false }),
      ],
    });
  });
  await page.route(`${base}/c-1/imports`, (route) => {
    posted.push(route.request().postDataJSON());
    return json(route, { queued: 1, rejected: [{ name: "Plan_01.pdf", error: "İsimlendirme standardına uymuyor." }] });
  });
  await page.route(`${base}/imports`, (route) =>
    json(
      route,
      posted.length
        ? [
            {
              id: "r-1",
              name: "Kesit_AA.pdf",
              sourcePath: "Project Files",
              versionNumber: 1,
              sizeBytes: 2048,
              targetFolderId: "x",
              targetFolderName: "01-WIP",
              status: "done",
              bytesReceived: null,
              cancellable: false,
              action: "new",
              fileId: null,
              error: null,
              requestedBy: "E2E Admin",
              createdAt: "2026-11-01T09:00:00.000Z",
              finishedAt: "2026-11-01T09:00:05.000Z",
            },
          ]
        : [],
    ),
  );
  // Two-way (Connect 0.7.0): read-only until a project manager turns sending on.
  const twoWay = { saved: [] as unknown[], settings: twoWaySettings({}) };
  await page.route(`${base}/c-1/two-way`, (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      twoWay.saved.push(body);
      twoWay.settings = twoWaySettings({ ...body, outboundEnabledAt: body.confirmOutbound ? "2026-11-28T10:00:00.000Z" : null });
    }
    return json(route, twoWay.settings);
  });
  await page.route(`${base}/c-1/two-way/preview`, (route) =>
    json(route, { files: [], records: [{ kind: "issue", count: 4 }], fields: { issue: ["title", "description", "status", "dueDate", "comment.body"], rfi: ["title", "question"], file: ["name", "content"] }, hosts: ["developer.api.autodesk.com"] }),
  );
  await page.route(`${base}/c-1/conflicts`, (route) => json(route, []));
  await page.route(`${base}/c-1/pushes`, (route) => json(route, []));
  // Connect 0.13.0: "Dokümanları ACC ile eşitle".
  const mirror = { saved: [] as unknown[] };
  await page.route(`${base}/c-1/mirror/options`, (route) =>
    json(route, {
      rootFolderId: "root",
      accFolders: [
        { id: "urn:pf", path: "Project Files" },
        { id: "urn:pf-arc", path: "Project Files/Mimari" },
        { id: "urn:plans", path: "Plans" },
      ],
      suggested: { id: "urn:pf", path: "Project Files" },
      usesIsoStates: true,
      pushStates: ["shared", "published"],
      otherMappings: 1,
    }),
  );
  await page.route(`${base}/c-1/mirror`, (route) => {
    const body = route.request().postDataJSON() as { externalFolderId: string; externalFolderPath: string; pushStates: string[] };
    mirror.saved.push(body);
    const mapping = { id: "m-1", folderId: "root", folderPath: "", folderState: null, externalFolderId: body.externalFolderId, externalFolderPath: body.externalFolderPath, direction: "both", pushStates: body.pushStates, enabled: true, lastScanAt: null, lastError: null, mirror: true };
    twoWay.settings = twoWaySettings({ outboundEnabledAt: "2026-12-02T10:00:00.000Z", mappings: [mapping] });
    return json(route, { mapping, turnedOff: 1, needsWriteReconnect: false, scanQueued: true });
  });
  return { posted, brought, twoWay, mirror };
}

function twoWaySettings(over: Record<string, unknown>) {
  return {
    recordDirection: "in",
    conflictRule: "latest",
    deletionPolicy: "report",
    pushKinds: ["issue"],
    outboundEnabledAt: null,
    outboundEnabledBy: null,
    lastPushAt: null,
    pushError: null,
    writeScopes: true,
    needsWriteReconnect: false,
    outboundBlocked: null,
    mappings: [],
    openConflicts: 0,
    ...over,
  };
}

test("Forma Eşitleme says what is missing when the server has no Autodesk app", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  await expect(page.getByRole("heading", { name: "Forma Eşitleme", exact: true })).toBeVisible();
  await expect(page.getByText(/AUTODESK_CLIENT_ID ve AUTODESK_CALLBACK_URL/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Hepsini Getir", exact: true })).toHaveCount(0);
  await expect(page.getByText("Henüz bir şey getirilmedi.", { exact: true })).toBeVisible();
});

test("Hepsini Getir brings every record kind step by step and can be cancelled", async ({ page }) => {
  const { project } = await runState();
  const { brought } = await fakeAutodesk(page, project.id);
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  await expect(page.getByText("Örnek Metro Hattı", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Hepsini Getir", exact: true }).click();
  await expect(page.getByText("Sürüyor", { exact: true })).toBeVisible();
  expect(brought).toEqual([{ kinds: KINDS }]);
  await expect(page.getByRole("progressbar", { name: "Kayıtlar" })).toHaveAttribute("aria-valuenow", "25");
  await expect(page.getByRole("listitem").filter({ hasText: "Sorunlar" }).getByText("5 kayıt · 1 güncellendi, 4 değişmedi", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Formlar" }).getByText("alınıyor…", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "İptal", exact: true }).click();
  await expect(page.getByText("İptal Edildi", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "İptal", exact: true })).toHaveCount(0);
});

test("with no record kind chosen the sync page says record sync is off, not 'Tamamlandı' (Connect 0.16.0)", async ({ page }) => {
  const { project } = await runState();
  await fakeAutodesk(page, project.id);
  const base = `**/api/v1/projects/${project.id}/integrations/autodesk`;
  // What the document mirror used to leave: no kinds, and a run that finished in a moment without steps.
  await page.route(base, (route) => json(route, { configured: true, callbackUrl: "https://cde.test/cb", connections: [{ ...connection(project.id), syncKinds: [] }] }));
  await page.route(`${base}/c-1/progress`, (route) =>
    json(route, { run: { ...syncRun("running"), status: "done", steps: [], projectStep: "done", percent: 100, finishedAt: "2026-11-01T09:00:01.000Z" } }),
  );
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  await expect(page.getByText("Kayıt eşitlemesi kapalı", { exact: true })).toBeVisible();
  await expect(page.getByText("Tamamlandı", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Seçerek Getir ile kayıt türlerini seçin/)).toBeVisible();
});

test("Seçerek Getir browses Autodesk Docs, queues the selected files and lists the result", async ({ page }) => {
  const { project } = await runState();
  const { posted } = await fakeAutodesk(page, project.id);
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  await expect(page.getByText("Örnek Metro Hattı", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Seçerek Getir", exact: true }).click();
  const pick = page.getByRole("dialog", { name: "Seçerek Getir" });
  await expect(pick.getByText("ACC'de 3 · CDE'de 3", { exact: true }).first()).toBeVisible();
  await pick.getByRole("button", { name: "Autodesk Docs'tan Dosya Seç", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Autodesk'ten Getir" });
  await dialog.getByText("Project Files", { exact: true }).click();
  await expect(dialog.getByText("Kesit_AA.pdf", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Yeni sürüm var (CDE'de v2)", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Merkez.rvt" })).toBeDisabled();

  await dialog.getByRole("checkbox", { name: "Kesit_AA.pdf" }).check();
  await dialog.getByRole("checkbox", { name: "Plan_01.pdf" }).check();
  await expect(dialog.getByText("2 dosya seçildi", { exact: true })).toBeVisible();
  // Into a writable subfolder of the project.
  const subfolder = dialog.getByRole("combobox", { name: "Alt klasör seç…" });
  await subfolder.selectOption({ index: 1 });
  const submit = dialog.getByRole("button", { name: "2 Dosyayı Getir", exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(dialog.getByText(/1 dosya kuyruğa alındı/)).toBeVisible();
  await expect(dialog.getByText("İsimlendirme standardına uymuyor.", { exact: false })).toBeVisible();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    files: [
      { itemId: "i-1", versionId: "v-1", name: "Kesit_AA.pdf", path: "Project Files" },
      { itemId: "i-2", versionId: "v-2", versionNumber: 3, name: "Plan_01.pdf" },
    ],
  });
  await dialog.locator(".dialog-actions").getByRole("button", { name: "Kapat", exact: true }).click();

  const row = page.getByRole("row").filter({ hasText: "Kesit_AA.pdf" });
  await expect(row.getByText("Yeni", { exact: true })).toBeVisible();
  await expect(row.getByText("01-WIP", { exact: true })).toBeVisible();
});

test("a connection that lost its Autodesk sign-in is red, says why and offers Yeniden Bağlan", async ({ page }) => {
  const { project } = await runState();
  await fakeAutodesk(page, project.id);
  const lost = { ...connection(project.id), status: "needs_reauth", reauthReason: "client_changed", clientMatches: false, region: "EMEA", regionSource: "detected" };
  await page.route(`**/api/v1/projects/${project.id}/integrations/autodesk`, (route) =>
    json(route, { configured: true, callbackUrl: "https://cde.test/cb", clientId: "client-1", defaultRegion: "US", browseSignedIn: false, connections: [lost] }),
  );
  let reconnected = false;
  await page.route(`**/api/v1/projects/${project.id}/integrations/autodesk/c-1/reconnect`, (route) => {
    reconnected = true;
    return json(route, { authorizeUrl: `/projects/${project.id}/forma-esitleme?autodesk=reconnected` });
  });
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  await expect(page.getByText("Yeniden Oturum Gerekli", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "farklı bir uygulamayla açılmış" })).toBeVisible();
  await expect(page.getByText("Bölge: EMEA (hub'dan algılandı)", { exact: true })).toBeVisible();
  // Nothing to bring until the sign-in is back.
  await expect(page.getByRole("button", { name: "Hepsini Getir", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Yeniden Bağlan", exact: true }).click();
  await expect(page).toHaveURL(/autodesk=reconnected/);
  expect(reconnected).toBe(true);
});

test("Yönetim → Forma Eşitleme shows the APS app, the setup steps and the real (empty) connection list", async ({ page }) => {
  await page.goto("/administration");
  await page.getByRole("button", { name: "Forma Eşitleme", exact: true }).click();
  await expect(page.getByRole("heading", { name: "APS Uygulaması", exact: true })).toBeVisible();
  await expect(page.getByText("Tanımlı değil", { exact: true })).toBeVisible();
  await expect(page.getByText("Örnek Metro Hattı", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Henüz hiçbir proje bir ACC projesine bağlanmadı/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "2. ACC → Account Admin → Custom Integrations", exact: true })).toBeVisible();
  const callback = page.getByRole("textbox", { name: "Callback adresi" }).first();
  await expect(callback).toHaveValue(/\/api\/v1\/integrations\/autodesk\/callback$/);

  await page.getByRole("textbox", { name: "Client ID", exact: true }).fill("e2e-aps-client-0001");
  await page.getByLabel("Client secret").fill("e2e-secret");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByText("APS uygulaması kaydedildi.", { exact: true })).toBeVisible();
  await expect(page.getByText("Kaynak: Yönetim ekranı", { exact: true })).toBeVisible();
  await expect(page.getByText("Kayıtlı (gösterilmez)", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Client ID", exact: true }).first()).toHaveValue("e2e-aps-client-0001");
  // Back to "not set up" for the other specs.
  expect((await page.request.delete("/api/v1/admin/forma-sync/settings")).ok()).toBe(true);
});

test("Çift Yönlü Eşitleme: the project manager turns SiteKeep → ACC on after seeing what is sent", async ({ page }) => {
  const { project } = await runState();
  const { twoWay } = await fakeAutodesk(page, project.id);
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  const panel = page.getByTestId("forma-two-way");
  await expect(panel.getByRole("heading", { name: "Çift Yönlü Eşitleme" })).toBeVisible();
  await panel.getByTestId("forma-two-way-direction").selectOption("both");
  // Nothing is saved before the confirmation that lists what leaves SiteKeep.
  const confirm = page.getByTestId("forma-two-way-confirm");
  await expect(confirm).toContainText("Sorunlar ve yorumlar: title, description, status, dueDate, comment.body");
  await expect(confirm).toContainText("developer.api.autodesk.com");
  expect(twoWay.saved).toEqual([]);
  await page.getByTestId("forma-two-way-confirm-button").click();
  await expect(confirm).toHaveCount(0);
  expect(twoWay.saved).toEqual([{ recordDirection: "both", confirmOutbound: true }]);
  await expect(panel.getByTestId("forma-two-way-direction")).toHaveValue("both");
  await expect(panel.getByRole("button", { name: "Şimdi Gönder" })).toBeVisible();
});

test("Çift Yönlü Eşitleme asks for a write sign-in when a direction needs it", async ({ page }) => {
  const { project } = await runState();
  const { twoWay } = await fakeAutodesk(page, project.id);
  twoWay.settings = twoWaySettings({ recordDirection: "both", writeScopes: false, needsWriteReconnect: true, outboundEnabledAt: "2026-11-28T10:00:00.000Z" });
  const reconnect: unknown[] = [];
  await page.route(`**/api/v1/projects/${project.id}/integrations/autodesk/c-1/reconnect`, (route) => {
    reconnect.push(route.request().postDataJSON());
    return json(route, { authorizeUrl: `/projects/${project.id}/forma-esitleme?autodesk=reconnected` });
  });
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  const alert = page.getByTestId("forma-two-way-write");
  await expect(alert).toContainText("yalnızca okuyabilir");
  await alert.getByRole("button", { name: "Yeniden Bağlan (Yazma İzni Gerekiyor)" }).click();
  await expect(page).toHaveURL(/autodesk=reconnected/);
  expect(reconnect).toEqual([{ write: true }]);
});

test("Forma Eşitleme is in the project menu for a project administrator before any ACC connection", async ({ page }) => {
  const { project } = await runState();
  await page.goto(`/projects/${project.id}/files`);
  const nav = page.getByLabel("Proje navigasyonu");
  await expect(nav.getByRole("link", { name: "Forma Eşitleme" }).first()).toBeVisible();
});

test("Dokümanları ACC ile eşitle: a connection without it offers the mirror with the safe defaults and turns it on", async ({ page }) => {
  const { project } = await runState();
  const { mirror } = await fakeAutodesk(page, project.id);
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  const card = page.getByTestId("forma-mirror");
  await expect(card.getByRole("heading", { name: "Dokümanları ACC ile Eşitle" })).toBeVisible();
  await expect(card).toContainText("Tüm klasörler, iki yönlü");
  await expect(card).toContainText("üzerine yazılmaz");
  await expect(card.getByTestId("forma-mirror-acc")).toHaveValue("urn:pf");
  await expect(card.getByTestId("forma-mirror-state-shared")).toBeChecked();
  await expect(card.getByTestId("forma-mirror-state-published")).toBeChecked();
  await expect(card.getByTestId("forma-mirror-state-wip")).not.toBeChecked();
  await expect(card.getByTestId("forma-mirror-state-none")).not.toBeChecked();
  await expect(card).toContainText("1 klasör eşlemesi kapatılır");
  // Interval, last and next sync of the connection are on the page.
  await expect(page.getByTestId("forma-sync-times").first()).toContainText("son eşitleme");
  await expect(page.getByTestId("forma-sync-interval").first()).toHaveValue("30");
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/forma-page-sync-times.png` });
    await card.screenshot({ path: `${SHOTS}/forma-mirror-offer.png` });
  }
  await card.getByTestId("forma-mirror-start").click();
  await expect(card.getByText("Açık", { exact: true })).toBeVisible();
  await expect(card).toContainText("Dokümanlar (proje kökü) ↔ ACC Project Files · çift yönlü");
  expect(mirror.saved).toEqual([{ externalFolderId: "urn:pf", externalFolderPath: "Project Files", pushStates: ["shared", "published"], intervalMinutes: 30, confirmOutbound: true }]);
  // The mirror is in the two-way panel's mappings too.
  await expect(page.getByTestId("forma-two-way-mappings")).toContainText("Dokümanlar (proje kökü)");
  if (SHOTS) await card.screenshot({ path: `${SHOTS}/forma-mirror-on.png` });
});

test("the connect form offers 'Dokümanları ACC ile eşitle', ticked, and turns the mirror on when back from Autodesk", async ({ page }) => {
  const { project } = await runState();
  const { mirror } = await fakeAutodesk(page, project.id);
  let connected = false;
  const base = `**/api/v1/projects/${project.id}/integrations/autodesk`;
  await page.route(base, (route) => json(route, { configured: true, callbackUrl: "https://cde.test/cb", connections: connected ? [connection(project.id)] : [] }));
  await page.route(`${base}/catalog`, (route) =>
    json(route, { available: true, hubs: [{ id: "b.hub", name: "7Dimensions", region: "EMEA", acc: true, projects: [{ id: "b.acc-1", name: "Yeşilvadi" }], via: ["app"], needsIntegration: false }], user: { signedIn: false, error: null, warnings: [] }, app: { available: true, error: null, publicClient: false }, clientId: "e2e-client" }),
  );
  const asked: unknown[] = [];
  await page.route(`${base}/connect`, (route) => {
    asked.push(route.request().postDataJSON());
    connected = true;
    return json(route, { authorizeUrl: `/projects/${project.id}/forma-esitleme?autodesk=connected&mirror=1` });
  });
  await page.goto(`/projects/${project.id}/forma-esitleme`);
  const option = page.getByTestId("forma-connect-mirror");
  await expect(option).toBeChecked();
  await expect(page.getByText("Dokümanları ACC ile eşitle: tüm klasörler, iki yönlü")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/forma-connect-form-mirror.png`, fullPage: true });
  await page.getByRole("combobox", { name: "ACC projesi" }).selectOption("b.hub|b.acc-1");
  await page.getByRole("button", { name: "Autodesk ile Bağlan" }).click();
  await expect(page).toHaveURL(/autodesk=connected&mirror=1/);
  expect(asked[0]).toMatchObject({ externalProjectId: "b.acc-1", mirror: true });
  await expect(page.getByTestId("forma-mirror")).toContainText("Dokümanlar (proje kökü) ↔ ACC Project Files · çift yönlü");
  expect(mirror.saved).toHaveLength(1);
});
