# Forma file sync

Bringing **records, folders and files** from Forma / Autodesk ACC into the CDE (and writing published content
back). Working today: **record** sync (issues, reviews, forms, RFIs (bilgi talebi),
submittals, locations, users and companies) and **manual file import**. Automatic file
runs from folder mappings (phase 2) and outbound writing are not available yet.

Design (archive, not a contract):
Backup and Forma Sync §2.
This page is the only place for Autodesk in a project; Project Settings has no Autodesk tab
(`?sekme=autodesk` and `?sekme=forma-esitleme` redirect here). Secrets are not written down.

---

## Today

Path: project menu **Administration → Forma Sync** (`/projects/:id/forma-esitleme`,
project administrators; the API enforces the same rule).

| Part | What | Real? |
|---|---|---|
| ACC Project | pick an ACC project from the list → Connect with Autodesk; when connected: name, account, automatic sync (every 30 min, stop/start), Change | yes |
| Bring | **Bring All** (all record types) · **Bring Selected** (chosen record types, with ACC/CDE counts; or files from Autodesk Docs) | yes |
| Transfer | record sync step by step (per type ✓ / fetching / waiting, record count, percentage, **Cancel**) and files (queued / downloading percentage and MB / processing / new / new version / already up to date / cancelled / error, **Cancel**) | yes |

Nothing is brought in on connecting, and automatic sync starts turned off; Bring All or
bringing selected types brings those types and turns automatic sync on. Bringing
individual records does not.

A CDE project has a single ACC project: the most recently signed-in one (`authorized_at`). When
Change connects to another project, automatic sync of the earlier ones stops; records and
files already brought in stay where they are.
| Administration (system) → Forma Sync | APS app (Client ID, secret, callback, default region), setup steps, Test Connection, every project's connection with its real state (status, reason, region, last/next sync, who signed in); empty state when none | yes (Connect 0.6.0). The folder-mapping sample screen only with the developer flag `CONNECT_FORMA_DEMO=1` |

### How Bring from Autodesk works

1. `GET /projects/:pid/integrations/autodesk/:cid/docs?folder=<urn>`: Data Management with the
   connection's own token (`topFolders`, `folders/:id/contents`). If the hub is not in the
   connection, it is found on first opening and saved. Each file has `imported`:
   which CDE file it was previously brought into, and with which Autodesk version.
2. `POST …/:cid/imports` `{ targetFolderId, files[] }`: upload permission, the folder
   gate and the naming standard are checked immediately; files that fail are returned as
   `rejected`. Each accepted file becomes a separate `autodesk_file_import` job.
3. Job: the version is re-read from Data Management → OSS `signeds3download` →
   streamed from the signed S3 URL into `storage.put` (not buffered in memory) → `addVersion` →
   `afterVersionAdded` (IFC → Fragments, preview, title block (antet), audit log
   `via: "autodesk"`).
4. Item ↔ CDE file in `external_entity_links` (`kind: "document"`,
   `nativeType: "file"`, `metadata.versionNumber`). If the same item is brought again,
   a version is added to its own CDE file (even if it has been moved/renamed);
   the same or an older version is skipped as "already up to date".
5. Privacy: all calls go through `outboundFetch` (`entegrasyon:autodesk`);
   the S3 download is logged under the same connection and stops when it is turned off.

6. Progress: downloaded bytes are counted during the process (`bytesReceived`, only on the
   "downloading" row). On restart, an interrupted transfer starts over
   (the queue job runs again; on startup, transfers whose job was lost
   are returned to the queue by `resumeInterruptedImports`).

### Cancel

- Record sync (`POST …/:cid/sync/cancel`): if queued, it never starts; if running, it stops
  before the next type, and what has been read is stored but processed into the project tabs on the next full
  run. Steps are tracked with `GET …/:cid/progress`.
- File (`POST …/imports/:id/cancel`): if queued, it does not start; while downloading, the download is aborted and
  nothing is stored. It cannot be cancelled once the download has finished (processing).

### Record types (Bring Selected)

`GET …/:cid/records`: for each type, whether it is selected, how many records were in ACC at the last sync
(`null` = never read), and how many linked records are in the CDE. `POST …/:cid/records { kinds }`:
the selection is written to the connection (`autodesk_connections.sync_kinds`, `null` = all) and
a sync is queued immediately; scheduled runs also read only the selected types.
Types: issue, review, form, RFI, submittal, location, user
(together with companies). One way: ACC → CDE.

Individual records: in Bring Selected, a type is opened with "Show records".
`GET …/:cid/records/:kind?refresh=1` reads the type fully from ACC at that moment (stores it without processing
it into the project tabs) and lists: name, ACC number, status, updated in ACC, deleted
in ACC, CDE counterpart ("Open in CDE"), all flat fields provided by ACC (Details).
`POST …/:cid/records/bring { records: [{ kind, externalId }] }` immediately processes only the selected records into
the project tabs (`projectAutodeskRecords`); if the type is not in automatic sync, these
records are not updated later. 409 while a sync is running.

ACC endpoints (tested with a real account on 02.11.2026): companies
`hq/v1/accounts/{hesap}/projects/{proje}/companies` (account = hub ID, without
`b.`), submittals `submittals/v2`, review and form page size at most 50.
Issues, reviews, forms and submittals require a user token (401/403 with an
app token).

Code: `integrations/autodesk/documents.ts` (Data Management + OSS),
`integrations/autodesk/file-import.ts` (queue, job, list),
`integrations/autodesk/routes.ts`, web `features/admin/pages/ProjectFormaSync.tsx`.
Test: `apps/server/test/integrations/autodesk-files.test.ts`.

Limits: cloud-shared Revit models (C4R) carry no stored content
and appear as "Not Downloadable". RVT arrives as is; 3D only for IFC. Jobs run one after another in a single
queue; a large download holds up IFC conversions.

---

### Setup (once)

Administration → Forma Sync shows the same steps with the values to copy.

1. **APS application** (aps.autodesk.com → My Apps). Both types work:
   - "Desktop, Mobile, Single-Page App": PKCE only, no secret.
   - "Traditional Web App": PKCE + secret; token requests use Basic authentication. Only this type has an
     app token, so only it can list projects without a user sign-in and be checked with Test Connection.
2. The **callback** must be registered in the application exactly. The screen shows it (read-only,
   copyable): `AUTODESK_CALLBACK_URL` when set, else `<CDE_PUBLIC_URL>/api/v1/integrations/autodesk/callback`
   (without `CDE_PUBLIC_URL`: `CDE_WEB_URL`; the screen warns about a local or non-https address).
   Production: `https://app.sitekeep.org/api/v1/integrations/autodesk/callback`; local:
   `http://localhost:5173/api/v1/integrations/autodesk/callback`.
3. **Client ID and secret:** Administration → Forma Sync → APS App. The secret is encrypted with the
   installation's secret key (like the other secrets), never shown again; "Change" replaces it, empty keeps
   it, "Remove the secret" makes it a PKCE-only app. Stored in `system_settings` (`connect.autodesk.aps`).
4. **ACC Custom Integration.** In every ACC account whose projects are synced, the account administrator
   adds the Client ID under ACC → Account Admin → Custom Integrations. On an account where it is not added,
   sign-in works but the project returns 403.
5. **Test Connection:** app token + `GET /project/v1/hubs`; lists the accounts (hub, region, number of
   projects) or says what is wrong: invalid credentials, no secret (PKCE app), no hubs (Client ID not added
   anywhere), Autodesk unreachable. The callback cannot be tried this way (Autodesk checks it only at sign-in).
6. **Connect:** Forma Sync → ACC Project → pick the ACC project → Connect with Autodesk.

**Precedence:** what is saved on the admin screen wins; the environment (`AUTODESK_CLIENT_ID`,
`AUTODESK_CLIENT_SECRET`, `AUTODESK_CALLBACK_URL`, `AUTODESK_REGION`) is the fallback, so existing installs
keep working without a change. The app comes from one source as a whole (a saved Client ID never takes the
environment's secret). The screen shows the source; "Use the Server Environment" removes the saved app.
Routes (system administrators only, audited without the secret: `autodesk.settings_updated`,
`autodesk.settings_cleared`, `autodesk.settings_tested`): `GET /admin/forma-sync`,
`PUT|DELETE /admin/forma-sync/settings`, `POST /admin/forma-sync/test`. Calls go through the outbound
registry (connection `autodesk`).

### Hub list (connect form)

`GET …/autodesk/catalog` merges the hubs the app reaches (2-legged; only accounts with the Custom Integration)
with the hubs the user reaches with their own sign-in ("List My Hubs": `POST …/autodesk/browse`, an Autodesk
sign-in whose access token is kept in server memory for at most an hour and never stored; no connection is
made). A hub the user sees but the app does not, or whose projects return 403, is marked: the form names
the accounts and shows what to do (ACC → Account Admin → Custom Integrations → add this Client ID, copyable).
Fusion and personal hubs are left out. Autodesk's `meta.warnings` (e.g. a refused region) are shown.

### Region

ACC hubs live in US, EMEA or AUS. The region comes from the hub (`attributes.region`), when picking the
project or on first use, and is stored with the connection (`region`, `region_source = detected`). Calls about a
hub outside the US carry `x-ads-region` and `Region` (Data Management, ACC, HQ); the hubs list itself has none.
The project page shows the region; "Change region" sets it by hand (`PATCH …/:cid { region }`,
`region_source = manual`, kept over detection; `null` detects again). Unknown region: the installation default
(admin screen, else `AUTODESK_REGION`, else US).

### No needless work (Connect 0.6.0)

- **One run at a time per connection.** A request (Bring All, Bring Selected, the scheduler) that a queued or
  running run already covers (same or more record types; a full pass covers an incremental one) gets that run
  back (`coalesced: true`, the page says "already queued"); a queued narrower run is widened instead of
  queuing a second one. The run keeps its types and whether it is a full pass (`integration_sync_runs.kinds`,
  `full`).
- **Incremental reads.** Each type's last successful read is kept (`autodesk_connections.watermarks`). Issues
  are asked with `filter[updatedAt]=<last>..`, forms with `updatedAfter=<last>` (an API that refuses the filter
  with 400 is read in full instead). Reviews, RFIs, submittals, locations, users and companies have no usable
  filter (Reviews refuses it; the others are not verified with a real account yet): they are read in full, and a
  record whose content hash and deleted flag did not change is not written again.
- **Projection only of what changed.** Only records new or changed in the run, and records not linked to the
  project yet, are written into the project tabs; a change made in the CDE to an unchanged record stays.
- **Moved or imported project.** A record the project already holds without a link is linked instead of created
  again: issues by title, type and creation time; reviews by their ACC code (`ACC-REV-…`); RFIs and submittals by
  their ACC number (`ACC-RFI-…`); locations by name under the same parent. It is written only when ACC has a newer
  state. Forms are not matched yet.
- **Bring everything again (full sync):** `POST …/:cid/records { kinds, full: true }` (or `…/sync { full: true }`):
  no filters, every record projected again.
- **What happened:** each step shows "N records · X updated, Y unchanged" and the run a total line;
  run counts `changed_<type>` / `unchanged_<type>`.
- The sync and file import jobs run in the queue's interactive lane (SDK 0.22.0, [modules](../modules/README.md#job-lanes-sdk-0220)):
  they do not wait behind previews and text extraction of a large upload.

### Lost sign-in (needs re-authorisation)

A connection whose token cannot be refreshed gets `status = needs_reauth` and `reauth_reason`:
- `client_changed`: signed in with another APS app (Client ID) than the one in effect. Checked before any call to
  Autodesk, by the scheduler every minute and when the Client ID is changed on the admin screen.
- `refresh_rejected`: Autodesk refused the refresh (401, `invalid_grant`, `invalid_client`).

Then: the scheduler and Bring do not queue it (no retry every 30 minutes), a queued run fails without calling
Autodesk, Bring / file browsing answer 409 with the reason. The person who signed in (`authorized_by`, else the
creator) gets one in-app notification (`autodesk.reauth_required`); there is no e-mail type for it yet. The
project page shows a red "Sign-in Needed" badge, the reason and **Reconnect** (`POST …/:cid/reconnect`): a new
sign-in on the same connection row, so the chosen record types, the automatic sync and the links of brought
records and files stay. On return the state is cleared, the connection takes the app in effect, and an automatic
sync that was on runs at once. The admin screen lists such connections in red too.

Example (28.11.2026, issue #204): DIKIMEVI-NATOYOLU was signed in on 15.10 with an earlier Client ID; after the
access token expired every refresh sent that Client ID with the current secret ("The client credentials are
invalid") while the page still said "Connected". From Connect 0.6.0 it shows "Sign-in Needed" and Reconnect.

---

## Next step: automatic file run (phase 2)

Product contract: archive §2. To wire up the engine:

1. **Data Management API.** Hub, project, folder, item, version;
   scanning by `lastModifiedTime`. Scope `data:read` inbound; `data:write` / `data:create`
   if there is an outbound rule.
2. **Signed S3 streaming.** `signeds3download` / `signeds3upload`. Large IFC files
   are not buffered in memory; resume where it left off. A timeout at 100 MB+ was seen
   in Forma MCP.
3. **Mapping record.** (Forma project + folder) ↔ (CDE project + folder) + direction +
   filter (type, name, approval, subfolder). No two directions on the same pair.
4. **Job.** `jobs` type e.g. `forma-sync`. New file → CDE upload service
   (`via: forma-sync`). New version. On rename, `external_entity_links`.
   What is deleted in Forma stays in the CDE, marked "deleted at source".
5. **Outbound.** Published only. Goes out to the Autodesk cloud; an administrator's approval
   (an administrative setting, not explicit consent) + Privacy Centre (`entegrasyon:autodesk`).
6. **Endpoints.** `GET /admin/forma-sync` (real connections since 0.6.0) also reads real mappings and
   `integration_sync_runs`. `POST …/run` = Sync Now. Adding/deleting a
   mapping becomes persistent.
7. **forma-mcp is not embedded.** The logic moves to the Node APS client. MCP can remain only as an
   assistant tool (`cde_forma_sync_status` / `_run`).

Record sync is not part of this work; it stays as is.

---

## 1. Two layers (kept separate)

| Layer | Today | This screen |
|---|---|---|
| **Record** | Issue, review, RFI, form, member | Summary badge |
| **File** | Manual import (Bring from Autodesk); no mapping run | Bring modal + Recently Transferred |
