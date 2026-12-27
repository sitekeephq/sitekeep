# SiteKeep — OpenCDE and OAuth2

This document describes the live part of OpenCDE compliance. The research and the full plan are in `docs/archive/research/OPENCDE_ARASTIRMA.md`.

## 0. Status

| Part | Status | Note |
|---|---|---|
| Foundation API 1.1 + built-in OAuth2 | ✓ Live | §1 |
| Documents API 1.0 | ✓ Live | §1, §3a. Document upload, selection, download, version query |
| BCF file (.bcfzip 2.1 / 3.0) import / export | ✓ Live | `docs/features/BCF.md`. File exchange, not an API |
| BCF API 3.0 (live connection, e.g. Solibri BCF Live) | Pending | §6. The `CDE_OPENCDE_APIS=bcf` flag must stay off |

## 1. What is live

**OpenCDE Foundation API 1.1** (at the root address, outside `/api/v1`):

| Endpoint | What it does |
|---|---|
| `GET /foundation/versions` | Lists the OpenCDE APIs offered: `foundation 1.1` and `documents 1.0`. |
| `GET /foundation/1.1/auth` | Returns the OAuth2 addresses. Flow is `authorization_code_grant` only. `http_basic_supported: false`. No dynamic client registration. |
| `GET /foundation/1.1/current-user` | Returns the owner of the access token: `id` = email, `name`. Without a token, `401`. |

- Responses are JSON. Errors have the form `{ "message": "…" }` (`error.json` in the specification).
- Absolute addresses are built from `CDE_PUBLIC_URL`. If the variable is not set, the address the request came to is used.
- `api_base_url` is the full address of each API, e.g. `https://cde.company.local/foundation/1.1`.
- CORS headers are set for browser clients (`*`, no cookies).
- An unknown version (`/foundation/1.0/auth`) returns a JSON `404`.
- The list is data-driven (`apps/server/src/oauth/foundation.ts`, `OPENCDE_APIS`). Documents 1.0 is always announced.
  The BCF 3.0 entry is ready but is not announced until the flag is on: `CDE_OPENCDE_APIS=bcf`. **Do not turn the flag on before the BCF API goes live.**

**OpenCDE Documents API 1.0** (`api_base_url` = `<root>/documents/1.0`, specification:
https://github.com/buildingSMART/documents-API). Field names match `swagger.yaml` exactly.

| Endpoint (relative to base) | Counterpart in the specification | What it does |
|---|---|---|
| `POST /upload-documents` | `/upload-documents` | Takes `callback`, `files[]` (`file_name`, `session_file_id`, optional `document_id`); returns `upload_ui_url`, `expires_in`, `max_size_in_bytes`. |
| `POST /upload-sessions/{id}` | `upload_documents_url` | Takes file sizes; returns `documents_to_upload[]` (`upload_file_parts`, `upload_completion`, `upload_cancellation`). |
| `PUT` (or `POST`) `/upload-sessions/{id}/files/{fid}/parts/{n}` | `upload_file_parts[].url` | One part. 16 MB parts, `content_range_start/end` bounds inclusive, in any order. |
| `POST /upload-sessions/{id}/files/{fid}/completion` | `upload_completion` | Joins the parts, saves through the normal upload service, returns `DocumentVersion`. Calling it again gives the same result. |
| `POST /upload-sessions/{id}/files/{fid}/cancellation` | `upload_cancellation` | Deletes the parts, `204`. |
| `POST /select-documents` | `/select-documents` | Takes `callback`, optional `server_context`, `supported_file_extensions`; returns `select_documents_url`, `expires_in`. |
| `GET /selections/{id}` | `selected_documents_url` | `server_context` and the selected `documents[]` (`DocumentVersion`). |
| `GET /documents/{document_id}/versions` | `document_versions` | All versions, newest first. |
| `GET /documents/{document_id}/versions/{n}` | `document_version` | A single version. |
| `GET /documents/{document_id}/versions/{n}/metadata` | `document_version_metadata` | `metadata[]` (`name`, `value[]`, `data_type`): project, folder, version, uploader, date, size, SHA-256, description, attributes. |
| `GET /documents/{document_id}/versions/{n}/download` | `document_version_download` | The file itself (`200`, no redirect). Requires download permission. |
| `POST /document-versions` | `/document-versions` | `document_ids[]` → latest versions. `ETag` + `If-None-Match` → `304`. |

- `document_id` = the file ID in the CDE, `version_index` = version number, `version_number` = `v3`,
  `title` = file name without extension (document code), `document_details` = the file's page in the CDE.
- `server_context` is an opaque value: the last project and folder worked in. If the client sends it back in the next session, the page opens there.
  It is ignored if the user can no longer see that project.
- `include_authorization: true`: the parts go to the same server and need the Bearer token. No external storage; no external calls are made.
- `multipart_form_data` is not sent (the part body is plain binary). `additional_headers` contains only `Content-Length`.
- Errors are `{ "error", "message" }`. Expired session `410`, someone else's session `404`, missing permission `403`, no Bearer `401`.
- CORS: `*` on every endpoint (cookies are not accepted; these endpoints cannot be called with a browser session).

**CDE pages** (addresses the application opens in the browser, `apps/web/src/features/integrations/pages/OpenCdeDocuments.tsx`):

- `/opencde/upload?key=…` → **Upload from an External Application**: the requesting application (OAuth application name), incoming files, project and
  only the folders with write permission, a "Name in the CDE" per file (checked instantly against the naming standard),
  **Revision**, **Status / Suitability** (S0–S4, A1, B1, CR), **Description**, project attributes tied to the folder. **Cancel** or
  **Start Upload**. The server checks everything again; errors are shown on the file row.
- `/opencde/select?key=…` → **Select Documents for an External Application**: project, folder tree, search by name, multiple selection, filter for the requested
  extensions (e.g. only `.ifc`). **Cancel** or **Send Selection**.
- If the user is not signed in, the sign-in page comes first, then the same page opens.
- Revision and Status / Suitability are the version's ISO 19650 codes ([codes](CDE_STATES.md#codes)): normalised (`A` / `B` → `A1` / `B1`),
  checked against the state of the target folder before any byte is sent (refused when the project enforces the ISO 19650 rules,
  otherwise accepted with `warnings` in the page response), stored as the version's codes and, as before, in the file's
  `Revizyon` and `Uygunluk` attributes. `document_version_metadata` returns the version's codes under these names. If the project defines
  attributes with these names, the fixed field is hidden and the project's definition (list, required) is used. Description is the version description.

**Built-in OAuth2 authorization server:**

| Endpoint | What it does |
|---|---|
| `GET /oauth2/authorize` | Authorization code flow. PKCE (S256). Without a session, the sign-in page, then the consent page. |
| `POST /oauth2/token` | `authorization_code` and `refresh_token`. The refresh token is rotated on every use. |
| `POST /oauth2/revoke` | RFC 7009 revocation. If a refresh token is given, the whole family is revoked. |

- Implicit flow, password sign-in (ROPC) and client credentials are **not supported**.
- Parameters may be in the form body or in the query string (the bSI example uses the query).
- Both `redirect_uri` and `redirect_url` are accepted.
- In the token request `redirect_uri` is optional (the bSI example does not send it). If sent, it must match exactly.
- Client authentication: HTTP Basic or `client_secret_post`. The two cannot be used together.
- PKCE is required for public clients and optional for confidential clients. Only `S256`.
- A confidential client that does not use PKCE must send `state`.
- The authorization code is single-use and valid for at most 60 seconds. It is bound to the client, the redirect address and the PKCE value.
- The access token is valid for 1 hour, the refresh token for 30 days.
- Response: `access_token`, `token_type: "Bearer"`, `expires_in`, `refresh_token`, `scope`.

**Web interface:**

- Consent page `/oauth/consent`: "<Application> wants to access your account", permissions, **Approve** / **Deny**.
  It does not open inside another site's frame.
- Consent is remembered per user + application. The page is not shown again for the same permissions (except with `prompt=consent`).
- **My Account → Connected Applications**: application, permissions, last use, **Remove Access**.
- **Administration → OAuth Applications**: registration, editing, disabling, secret rotation, deletion, connection details.

## 2. Permissions (scope)

| Scope | Meaning |
|---|---|
| `read` | The existing `/api/v1`, read-only (same as "Read Only" on an API access token). |
| `write` | The existing `/api/v1`, read + write. |
| `bcf` | OpenCDE BCF API (when it arrives). |
| `documents` | The whole OpenCDE Documents API: upload (new document, new version), document selection, versions, metadata, download, version query. Shown as "OpenCDE Documents" on the consent page. AEC Pilot requests this together with `read` (`documents read`, §3b). |
| `documents:read` | Only selection, versions, metadata, download, version query; upload returns `403`. Shown as "OpenCDE Documents (read)" on the consent page. For read-only tools (viewers). |
| `mcp:read` / `mcp:write` | Only the hosted MCP endpoint (`/mcp`, AI module): read tools, or also write tools while write tokens are allowed. No direct `/api/v1` access. Claude connectors register themselves (RFC 7591) and ask for these; see [AI_PROVIDERS.md](AI_PROVIDERS.md#connect-claude-claudeai--mobile). |

- If the client sends no `scope`, it requests all registered permissions.
- A token that has only `bcf`/`documents`/`documents:read` cannot access `/api/v1` (`403`). `current-user` works.
  With `documents read` (the AEC Pilot preset and built-in client) the same token also reads `/api/v1` as the user:
  projects, folder contents, `naming/validate`, `cde/codes`, `attribute-definitions`, `delivery-plan` (what a desktop
  add-in needs to pick a target folder and check names before a headless upload).
- `read`/`write` do not grant access to the Documents API. Personal API access tokens (My Account) can also use the Documents API:
  "Read Only" selects and downloads, "Read + Write" also uploads. A token always works with the user's own folder permissions.
- Unknown scope names (e.g. `openid`) are ignored. A known scope that is not registered returns `invalid_scope`
  (a self-registered MCP client gets the registered part instead).
- `resource` (RFC 8707) may name `<origin>/mcp` (the token then carries only the MCP scopes and works only there) or `<origin>`;
  any other value returns `invalid_target`. A token request or refresh may repeat it, but not change it.

## 3. How to register an application (Solibri example)

1. **Administration → OAuth Applications → + Application**.
2. Name: `Solibri Office`. The description appears on the consent page.
3. Type: **Public Client** for a desktop application (PKCE required). If Solibri asks for a secret, choose **Confidential Client**.
4. Redirect address: the address Solibri provides. Desktop applications usually use `http://127.0.0.1/…` or
   `http://localhost/…`. These addresses match any port (RFC 8252). Other addresses must match exactly and must be https.
5. Permissions: `BCF Issues` + `Read` (`Write` if needed).
6. **Save**. For a confidential client the secret is shown **once**. Copy it.
7. The **Connection Details** button on the row shows what Solibri's private connection form asks for:
   server address (Foundation URL), authorization address, token address, `client_id`, redirect address. All can be copied.
8. In Solibri, enter the root address as the server address (e.g. `https://cde.company.local`). It finds the rest through `/foundation/versions` and
   `/foundation/1.1/auth`.

Note: Solibri BCF Live requires BCF API 3.0. This version has Foundation, OAuth and the Documents API; BCF is only
imported and exported as a .bcfzip file (`docs/features/BCF.md`, see §6).

## 3a. Uploading from AEC Pilot and other tools

A recipe for AEC Pilot's (Revit / Civil 3D) **Send to CDE** button and similar desktop tools. `<root>` = the server address the user
entered (e.g. `https://cde.company.local`).

**Built-in client (nothing to register):** every installation has the OAuth client **`sitekeep-aecpilot`** (migration
`0089_aecpilot_deliver`): Name `AEC Pilot`, **Public Client** (PKCE S256, no secret), redirect addresses
`http://127.0.0.1/aecpilot/opencde/oauth`, `http://localhost/aecpilot/opencde/oauth` and `http://[::1]/aecpilot/opencde/oauth`
(any port, path exact), permissions **OpenCDE Documents + Read** (`documents read`). AEC Pilot ships with this `client_id`.
Administration → OAuth Applications lists it first with the **Built-in** badge; it cannot be edited or deleted (`400`),
only **disabled** by a system administrator. While it is disabled, `/oauth2/authorize` shows the "application is disabled"
error page (`400`, no redirect to the add-in: RFC 6749 §4.1.2.1, the client is not valid), `/oauth2/token` and refresh
answer `invalid_client`, and access tokens already issued get `401` until it is enabled again. Token rules are those of
every client: access token 1 hour, refresh token 30 days and rotated, the Privacy Centre switch suspends it (`403 access_suspended`).

**Own entry (optional):** Administration → OAuth Applications → **Add AEC Pilot** (one click, offered while no enabled client
with the AEC Pilot redirect address exists, e.g. while the built-in one is disabled) creates the same values under a new
`cde-…` client ID for installations that want their own. Manual registration with the same values also works.

**Connecting (once per user, then the refresh token):**

1. `GET <root>/foundation/versions` → the `api_base_url` of the `documents 1.0` entry (= `<docs>`, e.g. `<root>/documents/1.0`).
2. `GET <root>/foundation/1.1/auth` → `oauth2_auth_url`, `oauth2_token_url`.
3. The tool opens a free local port (e.g. `http://127.0.0.1:53682/aecpilot/opencde/oauth`) and opens `oauth2_auth_url` in the browser with
   `response_type=code`, `client_id` (`sitekeep-aecpilot`), `redirect_uri`, `scope=documents read`, `state`, `code_challenge` (S256).
4. The user signs in and clicks **Approve**. The browser returns to `redirect_uri?code=…&state=…`.
5. `POST oauth2_token_url` (`grant_type=authorization_code`, `code`, `client_id`, `redirect_uri`, `code_verifier`) →
   `access_token` (1 hour), `refresh_token` (30 days, rotated on every use; store the new one).

**Upload (every "Send to CDE"):**

1. Start the IFC export (no need to wait for it to finish).
2. Open a local port; `POST <docs>/upload-documents` (Bearer):
   `{"callback":{"url":"http://127.0.0.1:<port>/<random>/","expires_in":3600},"server_context":"<previous value or none>","files":[{"file_name":"model.ifc","session_file_id":"<guid>"}]}`.
   If it is a new version of the same document, add `"document_id":"<document_id from the previous response>"` to the file.
3. Open the `upload_ui_url` from the response in the default browser (within `expires_in` seconds; default 10 minutes, single-use).
4. On the page, the user chooses the folder, name, revision and status and clicks **Start Upload**. The browser
   comes to `http://127.0.0.1:<port>/<random>/?upload_documents_url=…` (URL-encoded). On **Cancel**, `?user_cancelled_upload=true` arrives.
   Return a short "Done, you can go back to CAD" page to the browser.
5. `POST <upload_documents_url>` (Bearer) `{"files":[{"session_file_id":"<guid>","size_in_bytes":<size>}]}` →
   `server_context` and `documents_to_upload[].upload_file_parts`.
6. For each part: to `url` with `http_method`, the file bytes `content_range_start`–`content_range_end` (inclusive),
   with Bearer because `include_authorization: true`. Parts can be sent in parallel or in any order.
7. `POST <upload_completion.url>` (no body, Bearer) → `DocumentVersion`. Store the `document_id` and the `server_context` from step 5:
   the next send becomes a new version and the page opens in the same folder.
8. If the user gives up, `POST <upload_cancellation.url>` → `204`.

**Selection / download:** `POST <docs>/select-documents` `{"callback":{…},"supported_file_extensions":[".ifc"]}` →
open `select_documents_url` in the browser → `?selected_documents_url=…` (or `?user_cancelled_selection=true`) →
`GET` (Bearer) → download from `documents[].links.document_version_download.url`. For freshness use
`POST <docs>/document-versions` `{"document_ids":[…]}` and `If-None-Match`.

**Callback rules:** `callback.url` must match the application's registered redirect address exactly. Desktop applications with a registered loopback
address (`http://127.0.0.1/…`, `http://localhost/…`) may use any loopback port and path
(RFC 8252). An https web application only returns to its registered address. There is no redirect to any other address;
addresses containing `#`, a user name or a password are rejected. With personal API tokens, loopback only.

**Durations and limits:** the page link must be opened within 10 minutes at most and only works in the first browser session that opens it
(another user or another browser gets `403`). After the page is submitted, the instructions, parts and completion are valid for 24 hours.
`callback.expires_in` counts as 24 hours at most; once it passes, the page cannot be submitted (`410`). A single file at most
`max_size_in_bytes` (the server's upload limit, default 20 GB), at most 50 files per session, at most 200 documents in a selection.

**What happens:** completion uses the normal upload service (`addVersion` + `afterVersionAdded`): folder permission, review
gate, naming standard, required attributes, a new version if a file with the same name exists, IFC → Fragments, preview and
search text jobs, audit log (`file.uploaded` / `file.version_added`, `via: "opencde-documents"`). If permissions changed after the page
was submitted, completion is rejected.

**Audit log:** `opencde.upload_started`, `opencde.upload_prepared`, `opencde.upload_instructions`,
`opencde.upload_completed`, `opencde.upload_cancelled`, `opencde.select_started`, `opencde.documents_selected`,
`opencde.selection_read`, `opencde.select_cancelled`, downloads `file.downloaded` (`via: "opencde-documents"`).

**Contract test:** `apps/server/test/opencde-documents.test.ts` → "meets the AEC Pilot Send to CDE contract" replays AEC Pilot's
request sequence exactly (discovery, ready-made OAuth entry, upload-documents, page, callback with a random path, instructions,
two parts, additional headers, prefix/suffix framing if `multipart_form_data` is present, completion, two cancellation paths, error format).
SiteKeep does not send `multipart_form_data`; the client's framing step stays empty.

**Left out of the specification:** external storage and `multipart_form_data` (not needed, everything is local), keeping the connection alive with
whitespace on long completion requests (completion is a local join and is short), `303`
redirect on download (direct `200`), selecting an old version on the selection page (the latest version is always selected; old
versions are reached through `document_versions`).

## 3b. Headless upload and upload metadata (AEC Pilot "Deliver to SiteKeep")

Two SiteKeep extensions of Documents 1.0, advertised in `GET /foundation/versions` as
`"sitekeep:extensions": ["headless-upload", "upload-metadata"]`. A client that does not use them sees the standard protocol (§3a).

**`headless-upload`:** `POST <docs>/upload-documents` with `"sitekeep:target": {"project_id": "…", "folder_id": "…"}`
uploads without a browser page. `callback` becomes optional (when sent, the same callback rules apply). The server checks
everything the page would check, for every file, **before** anything is stored:

- the user may upload into the folder (no access to the project or folder → `404`; view-only folder, a folder that needs an
  approved review, or a token without upload right (`documents:read`) → `403`);
- name (empty, path characters, duplicate in the request), allowed extensions, the folder's naming standard;
- upload guards (`checkUpload`), new-version blockers (checked-out or locked document, `document_id` from another project);
- CDE codes: revision and suitability that do not fit the folder's state are refused when the project enforces codes,
  otherwise they come back as `sitekeep:warnings`;
- attributes: required attributes, list values, value types (keys = the attribute definition names of the folder).

Success: `200` with `upload_documents_url` and `"sitekeep:headless": true` (plus `expires_in` 86400, `max_size_in_bytes`,
`server_context` and, when there are any, `"sitekeep:warnings": [{session_file_id, code, message}]`). From there the
protocol is unchanged: sizes → parts → completion (24 hours). Refused:

```json
422 {"error": "validation_failed", "message": "…",
     "files": [{"session_file_id": "f1", "problems": [{"code": "naming", "message": "…"}]}]}
```

Problem codes: `invalid_name`, `duplicate_name`, `extension`, `naming`, `guard`, `document`, `codes`, `attribute`. Messages are in
the user's language (the user's SiteKeep language, else `Accept-Language`, else the server default): send `Accept-Language`.
Audit: `opencde.upload_refused` for a refusal; `opencde.upload_started`, `opencde.upload_prepared`, `opencde.upload_completed`
and `file.uploaded` / `file.version_added` carry `via: "opencde-documents"` and `headless: true`.

**`upload-metadata`:** each file may carry `"sitekeep:metadata": {"revision": "P01", "suitability": "S2", "description": "…",
"attributes": {"Disiplin": "Statik"}}` (all optional). Headless: applied to the new version (revision and suitability as the
`Revizyon` / `Uygunluk` attributes and CDE codes, description as the version comment, attributes on the document).
Browser mode (with `callback`, no `sitekeep:target`): the upload page opens pre-filled from the first file that has metadata,
with the notice "fields were filled from AEC Pilot"; the values the user submits on the page win.

**Full sequence (headless):**

```text
GET  <root>/foundation/versions                  → documents 1.0 api_base_url = <docs>, sitekeep:extensions
GET  <root>/foundation/1.1/auth                  → oauth2_auth_url, oauth2_token_url
browser: oauth2_auth_url?response_type=code&client_id=sitekeep-aecpilot
         &redirect_uri=http://127.0.0.1:<port>/aecpilot/opencde/oauth&scope=documents%20read
         &state=…&code_challenge=…&code_challenge_method=S256   → sign in, Approve → loopback ?code=…&state=…
POST oauth2_token_url  grant_type=authorization_code, code, client_id, redirect_uri, code_verifier
                                                 → access_token (1 h), refresh_token (30 d, rotated), scope "documents read"
GET  <docs>/current-user                         (Bearer)
GET  <root>/api/v1/projects                      → choose project
GET  <root>/api/v1/projects/<pid>/folders/<fid>/contents        → choose folder (canUpload)
GET  <root>/api/v1/projects/<pid>/folders/<fid>/naming/validate?name=…   (optional pre-check)
GET  <root>/api/v1/projects/<pid>/cde/codes, …/attribute-definitions, …/delivery-plan   (optional)
POST <docs>/upload-documents  {"sitekeep:target":{"project_id":"<pid>","folder_id":"<fid>"},
        "files":[{"file_name":"AECP-S-0001.ifc","session_file_id":"f1",
                  "sitekeep:metadata":{"revision":"P01","suitability":"S0","attributes":{"Disiplin":"Statik"}}}]}
                                                 → 200 {upload_documents_url, "sitekeep:headless":true}  |  422 validation_failed
POST <upload_documents_url>  {"files":[{"session_file_id":"f1","size_in_bytes":123456}]}  → documents_to_upload[].upload_file_parts
PUT  <part.url>  bytes content_range_start–content_range_end (Bearer; parallel allowed)
POST <upload_completion.url>                     → DocumentVersion (store document_id: next time send it as files[].document_id)
```

After completion the normal pipeline runs (IFC → Fragments, previews, search text) and, with Connect 0.16.0, the new version
is pushed to Autodesk Forma within about a minute when an outbound folder mapping covers the folder
([FORMA_SYNC.md](FORMA_SYNC.md#immediate-push-connect-0160)).

**Contract test:** `apps/server/test/integrations/opencde-documents.test.ts` → "meets the AEC Pilot headless delivery contract"
(discovery → PKCE → token → lookups → headless upload of two files with metadata → parts → completion → new version by
`document_id`) and the refusal tests next to it.

## 4. Security notes

- Codes, access tokens, refresh tokens and secrets are stored only as SHA-256 hashes.
- OAuth access tokens are stored in the `tokens` table as `kind = "oauth"`. They go through the **same** Bearer
  validation and the same project/folder permission checks as API access tokens. An application cannot see more than the user's permissions.
- An OAuth token cannot do work that requires a browser session: token management, password, administration changes, granting consent,
  removing a connected application, office editing in the browser. The MCP endpoint only accepts personal API access tokens.
- A code is only issued with a browser session. Calling `/oauth2/authorize` with a Bearer token goes to the sign-in page.
- There is never a redirect to an unregistered redirect address. Unknown-client and wrong-address errors are shown to the user as a page.
- The return address after sign-in (`/login?next=`) can only be `/oauth2/authorize` on the same server.
- If a code is used a second time, all tokens issued from that code are revoked.
- If an old refresh token arrives again, the whole family (access + refresh) is revoked and recorded in the audit log.
- When an application is disabled, its tokens stop working immediately. Re-enabling brings them back.
  The built-in `sitekeep-aecpilot` client can be disabled but not edited or deleted.
  Deleting it also deletes the consents and tokens.
- While **Turn Off All External Connections** (Privacy Centre) is on, OAuth access tokens and API
  access tokens are suspended: requests with them get `403 access_suspended`. Nothing is deleted; they
  work again when the switch is turned off ([privacy](PRIVACY.md#turn-off-all-external-connections)).
- Failed requests to `/oauth2/token` and `/oauth2/revoke` are limited per IP: 20 errors in 10 minutes, then `429` + `Retry-After`.
  The counter is in memory, per server process. Behind a reverse proxy the client IP comes from `X-Forwarded-For` of a
  trusted proxy (`CDE_TRUST_PROXY`, [reverse proxy](../onprem/reverse-proxy.md)).
- Audit log: `oauth.authorize`, `oauth.consent_granted`, `oauth.consent_denied`, `oauth.token_issued`,
  `oauth.token_refreshed`, `oauth.token_failed`, `oauth.code_reused`, `oauth.refresh_reused`, `oauth.revoked`,
  `oauth.client_*`. The details contain no secret values.
- In logs, the `code`, `access_token`, `refresh_token`, `client_secret`, `code_verifier`, `token` query parameters and
  `sitekeep_…` tokens (and the `7dcde_…` ones issued before 1.0.2) are masked with `***` (`redactUrl`, `redactSecrets`).
- In production, **HTTPS and `CDE_PUBLIC_URL` are required**. Foundation requires at least TLS 1.2. The customer's internal CA certificate
  must be trusted on the Windows machines where Solibri runs.

## 5. Future SSO (Keycloak / Entra ID)

- The addresses in the `/foundation/1.1/auth` response are configurable: `CDE_OAUTH_AUTH_URL`, `CDE_OAUTH_TOKEN_URL`.
- Today these variables only change the announced address. Tokens (JWT) issued by an external identity provider are not
  **validated** yet. So leave them empty for now.
- Work needed: JWT validation with JWKS, `sub`/`email` → 7D user mapping, scope mapping, a flag to turn off the built-in server.

## 6. Next steps

1. **BCF API 3.0** (research §7.1 step B): projects, topic, comment, viewpoint. After the viewer branch is merged.
   When done, `CDE_OPENCDE_APIS=bcf` and the Solibri private connection application.
2. ~~Documents API 1.0~~ ✓ (see §1, §3a).
3. Dynamic client registration (`oauth2_dynamic_client_reg_url`): if needed, Phase 3.
4. Shared store for rate limiting (if there are several server processes).

## 7. Smoke test (manual)

`apps/server/scripts/opencde-smoke.mjs` runs the whole flow against a running **local** development server:
versions → auth → sign-in → temporary public client → authorize (PKCE) → consent → code → token → current-user and `/api/v1`
→ refresh rotation → reuse detection → Documents API (foreign callback rejected, upload and selection pages opened and
cancelled; no file is written) → Remove Access → client deletion.

```bash
cd apps/server
node --env-file=.env.development scripts/opencde-smoke.mjs
```

- Environment: `PORT` (default 8787) or `CDE_SMOKE_BASE`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
- Only works on `127.0.0.1` / `localhost` addresses. It stops if another address is given.
- It does not print tokens in full. It deletes the temporary client at the end.
- In development, Vite (`:5173`) forwards `/foundation`, `/oauth2` and `/documents` requests to the server. Use this address when testing with Solibri and AEC Pilot
  (page links are also built with this address).

## 7a. Local server for AEC Pilot client tests

`apps/server/scripts/aecpilot-e2e-server.mjs` starts a throw-away SiteKeep for the AEC Pilot (C#) end-to-end tests: embedded
database in a new temporary `DATA_DIR`, no Enterprise modules, seeded user / project / folders, the built-in client already
approved for the user (so `/oauth2/authorize` with the user's session cookie answers `302` with `?code=` at once).

```bash
export PATH=~/.nvm/versions/node/v22.23.3/bin:$PATH   # Node 22
npm ci                                                 # once
cd apps/server && npm run e2e:aecpilot                 # PORT=8790 by default
```

- Base URL `http://127.0.0.1:8790`, Documents API `http://127.0.0.1:8790/documents/1.0`.
- User `pilot@aecpilot.test` / `Cati-Kiris-Kolon-47` (administrator `admin@aecpilot.test` / `Kule-Vinc-Beton-91`).
- Project `AECP`; folder `01-WIP / Modeller` (upload right, naming standard `AECP-{A|S|M}-NNNN`, e.g. `AECP-S-0001.ifc`, optional list
  attribute `Disiplin`: Mimari / Statik / Mekanik); folder `Shared` (view only: headless upload → `403`).
- The ids and URLs are printed and written to `<DATA_DIR>/aecpilot-e2e.json`; the server log is `<DATA_DIR>/server.log`.
- The sign-in, consent and browser upload pages need a web build (`npm run build -w @sitekeep/web`); the headless flow does not.
- Environment: `PORT`, `DATA_DIR`, `AECPILOT_E2E_KEEP=1` (reuse a `DATA_DIR`), `SITEKEEP_MODULES`. Ctrl+C stops it.

Without a browser: `POST /api/v1/auth/login` (JSON `email`, `password`) → `cde_session` cookie → `GET /oauth2/authorize?…` with the
cookie → `302` to `http://127.0.0.1:<port>/aecpilot/opencde/oauth?code=…` → token as in §3b.

## 8. Code map

| File | Contents |
|---|---|
| `apps/server/src/oauth/foundation.ts` | Foundation endpoints, the `OPENCDE_APIS` list |
| `apps/server/src/oauth/routes.ts` | `/oauth2/authorize`, `/oauth2/token`, `/oauth2/revoke` |
| `apps/server/src/oauth/authorize.ts` | Authorization request validation |
| `apps/server/src/oauth/service.ts` | Code, token, family, revocation |
| `apps/server/src/oauth/redirect.ts` | Redirect address rules (loopback) |
| `apps/server/src/oauth/api-routes.ts` | Consent page, Connected Applications, administration endpoints |
| `apps/server/src/db/schema-oauth.ts` | Tables (migration `0026_opencde_auth`) |
| `packages/shared/src/oauth.ts` | Scopes, Turkish labels, DTOs |
| `apps/web/src/features/integrations/pages/OAuthConsent.tsx`, `apps/web/src/features/admin/pages/AdminOAuth.tsx` | Consent page, administration tab |
| `apps/server/src/opencde/documents.ts` | Documents API 1.0 endpoints (`/documents/1.0/…`) |
| `apps/server/src/opencde/headless.ts` | Headless upload checks (`sitekeep:target`): folder right, names, naming, guards, codes, attributes → `validation_failed` problems |
| `apps/server/src/files/version-events.ts` | `onVersionAdded` (SDK 0.39.0): modules hear of every new version (Connect immediate push) |
| `apps/server/scripts/aecpilot-e2e-server.mjs` | Local server for the AEC Pilot client tests (§7a) |
| `apps/server/src/opencde/pages.ts` | API for the CDE pages (`/api/v1/opencde/sessions/…`), browser session only |
| `apps/server/src/opencde/common.ts` | Access and callback rules, `server_context`, `DocumentVersion` |
| `apps/server/src/db/schema-opencde-docs.ts` | Sessions, files, parts (migration `0030_opencde_docs`) |
| `packages/shared/src/opencde-documents.ts` | Scope → access, limits, page DTOs, Suitability codes |
| `apps/web/src/features/integrations/pages/OpenCdeDocuments.tsx` | Upload from an External Application, Select Documents for an External Application |
