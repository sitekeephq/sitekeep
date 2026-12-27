/**
 * AEC Pilot delivery (docs/features/OPENCDE.md "Built-in AEC Pilot client", §3b): the built-in
 * OAuth client is listed on Yönetim → OAuth with a "Yerleşik" badge, cannot be edited or deleted,
 * and a system administrator can switch it off (authorize then refuses it) and on again; an upload
 * started in browser mode with `sitekeep:metadata` opens the "Dış Uygulamadan Yükleme" page with the
 * fields pre-filled. Core only: passes with and without Enterprise modules.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../support/fixtures";

/** AECPILOT_BUILTIN_CLIENT_ID in @sitekeep/shared. */
const AECPILOT_BUILTIN_CLIENT_ID = "sitekeep-aecpilot";
const REDIRECT = "http://127.0.0.1:50123/aecpilot/opencde/oauth";

async function ok<T>(response: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }, action: string): Promise<T> {
  if (!response.ok()) throw new Error(`${action} failed (${response.status()}): ${await response.text()}`);
  return response.json();
}

function authorizeUrl(challenge: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: AECPILOT_BUILTIN_CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: "documents read",
    state: "e2e",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `/oauth2/authorize?${q}`;
}

/** Authorization code + PKCE for the built-in client as the signed-in administrator, consent approved. */
async function aecPilotToken(request: APIRequestContext, baseURL: string): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const a = await request.get(authorizeUrl(challenge), { maxRedirects: 0 });
  expect(a.status(), await a.text()).toBe(302);
  let target = a.headers()["location"]!;
  if (target.startsWith("/oauth/consent?")) {
    const params = Object.fromEntries(new URL(target, baseURL).searchParams);
    target = (await ok<{ redirectTo: string }>(await request.post("/api/v1/oauth/consent", { data: { params, approve: true } }), "consent")).redirectTo;
  }
  const code = new URL(target).searchParams.get("code");
  expect(code).toBeTruthy();
  const t = await ok<{ access_token: string; scope: string }>(
    await request.post("/oauth2/token", {
      form: { grant_type: "authorization_code", code: code!, client_id: AECPILOT_BUILTIN_CLIENT_ID, code_verifier: verifier, redirect_uri: REDIRECT },
    }),
    "token",
  );
  expect(t.scope).toBe("documents read");
  return t.access_token;
}

test("AEC Pilot: the built-in OAuth client is shown on Yönetim → OAuth and can be switched off and on", async ({ page, request }) => {
  await page.goto("/administration?tab=oauth");
  const row = page.getByTestId(`oauth-client-${AECPILOT_BUILTIN_CLIENT_ID}`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId("oauth-builtin-badge")).toBeVisible();
  await expect(row).toContainText(AECPILOT_BUILTIN_CLIENT_ID);
  // Built in: neither edited nor deleted, only switched off.
  await expect(row.getByRole("button", { name: /^(Düzenle|Edit)$/ })).toHaveCount(0);
  await expect(row.getByRole("button", { name: /^(Sil|Delete)$/ })).toHaveCount(0);
  // While it is enabled the one-click "AEC Pilot Ekle" is not offered.
  await expect(page.getByRole("button", { name: /AEC Pilot Ekle|Add AEC Pilot/ })).toHaveCount(0);

  await row.getByRole("button", { name: /Devre Dışı Bırak|Disable/ }).click();
  await expect(row).toContainText(/Devre Dışı|Disabled/);
  try {
    // Switched off: the authorize endpoint refuses the client (an error page, no redirect to the add-in).
    const refused = await request.get(authorizeUrl("x".repeat(43)), { maxRedirects: 0 });
    expect(refused.status()).toBe(400);
    await expect(page.getByRole("button", { name: /AEC Pilot Ekle|Add AEC Pilot/ })).toBeVisible();
  } finally {
    await row.getByRole("button", { name: /Etkinleştir|Enable/ }).click();
  }
  await expect(row.getByRole("button", { name: /Devre Dışı Bırak|Disable/ })).toBeVisible();
  const back = await request.get(authorizeUrl("x".repeat(43)), { maxRedirects: 0 });
  expect(back.status()).toBe(302);
});

test("AEC Pilot: an upload started with sitekeep:metadata opens the upload page pre-filled", async ({ page, request, baseURL }) => {
  if (!baseURL) throw new Error("E2E baseURL is not configured.");
  const s = randomUUID().slice(0, 4).toUpperCase();
  const project = await ok<{ id: string; rootFolderId: string }>(
    await request.post("/api/v1/projects", { data: { code: `AP${s}`, name: `E2E AEC Pilot ${s}`, template: "empty" } }),
    "project",
  );
  await ok(await request.post(`/api/v1/projects/${project.id}/folders`, { data: { parentId: project.rootFolderId, name: "Modeller" } }), "folder");

  const token = await aecPilotToken(request, baseURL);
  const start = await ok<{ upload_ui_url: string; "sitekeep:headless"?: boolean }>(
    await request.post("/documents/1.0/upload-documents", {
      headers: { authorization: `Bearer ${token}` },
      data: {
        callback: { url: "http://127.0.0.1:50124/aecpilot/callback/", expires_in: 600 },
        files: [
          {
            file_name: `AP${s}-S-0001.ifc`,
            session_file_id: "m1",
            "sitekeep:metadata": { revision: "P02", suitability: "s2", description: "AEC Pilot'tan teslim" },
          },
        ],
      },
    }),
    "upload-documents (browser mode)",
  );
  expect(start["sitekeep:headless"]).toBeUndefined();
  const ui = new URL(start.upload_ui_url);
  expect(ui.pathname).toBe("/opencde/upload");

  await page.goto(`${ui.pathname}${ui.search}`);
  await expect(page.getByTestId("opencde-prefilled")).toContainText("AEC Pilot");
  await expect(page.locator("td.pc-title")).toHaveText(`AP${s}-S-0001.ifc`);
  await expect(page.locator("label.field", { hasText: /Revizyon|Revision/ }).locator("input")).toHaveValue("P02");
  await expect(page.locator("label.field", { hasText: /Uygunluk|Suitability/ }).locator("select")).toHaveValue("S2");
  await expect(page.locator("textarea")).toHaveValue("AEC Pilot'tan teslim");
});
