# Forma file sync

Bringing **records, folders and files** from Forma / Autodesk ACC into the CDE (and writing published content
back). Working today: **record** sync (issues, reviews, forms, RFIs (bilgi talebi),
submittals, locations, users and companies), **manual file import**, and from Connect 0.7.0
**two-way sync**: folder mappings that run on their own in either direction, issues (and new RFIs)
written back to ACC, conflict rules, and the **Connect to ACC / Forma** step of the new-project wizard
([two-way sync](#two-way-sync-connect-070)).

Design (archive, not a contract):
Backup and Forma Sync §2.
This page is the only place for Autodesk in a project; Project Settings has no Autodesk tab
(`?sekme=autodesk` and `?sekme=forma-esitleme` redirect here). Secrets are not written down.

---

## Today

Path: project menu **Administration → Forma Sync** (`/projects/:id/forma-esitleme`,
project administrators; the API enforces the same rule). The entry is in the menu of every project administrator
whenever Connect is on, also before the project has a connection (it is where the connection is set up); a project
can still hide it in Menü ve İzinler. Members never see it.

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

Example (28.11.2026, issue #204): KUZEYKENT-YESILVADI was signed in on 15.10 with an earlier Client ID; after the
access token expired every refresh sent that Client ID with the current secret ("The client credentials are
invalid") while the page still said "Connected". From Connect 0.6.0 it shows "Sign-in Needed" and Reconnect.

---

## Two-way sync (Connect 0.7.0)

Issue #204 item 5. Before 0.7.0 everything went ACC → SiteKeep; a connection keeps working that way (direction
`in`, read scopes) until a project manager chooses otherwise.

### New-project wizard

Projects → New Project → Setup Wizard has an optional step **Connect to ACC / Forma** after the ISO 19650 rules
(SDK 0.23.0 [module step](PROJECT_SETUP_WIZARD.md#module-steps)), offered only when Connect is on and an APS app is set
(admin screen or `AUTODESK_*`):

1. **Do Not Connect** (nothing happens) or **Connect to an ACC Project**; the direction of records (ACC → SiteKeep,
   SiteKeep → ACC, two-way) and the conflict rule.
2. **Sign In with Autodesk** inside the wizard: `POST /integrations/autodesk/setup/authorize { write }` (write scopes only
   when something goes out), the callback keeps the tokens in `autodesk_setup_grants` (encrypted, one hour, per person)
   and returns to `/home?newProject=1&autodesk=setup`; the projects page opens the wizard again on the same step with
   its draft (kept in the browser). A cancelled sign-in returns with `autodesk=cancelled`.
3. Hub and ACC project: the app's hubs merged with the person's own (`GET …/setup/catalog?grant=`), with region and the
   Custom Integration hint, as on the project page.
4. Folder mappings: the ACC project's top folders and one level below (`GET …/setup/folders`); ACC folders named for an
   ISO state (Shared / Paylaşılan, Published / Yayınlanan, any language of the templates) are proposed for the top SiteKeep
   folder of that state. WIP is never proposed. Each mapping has its own direction.
5. What will leave SiteKeep is listed on the step and in the dry run's warnings; the dry run checks the sign-in (and its
   write scopes), the ACC project and that each mapped folder exists in the template, and warns about ACC → SiteKeep
   mappings into non-WIP folders (refused when the project enforces the ISO 19650 transitions).
6. **Create Project** makes the connection from the sign-in (records start syncing at once), the mappings by folder
   path and, when something goes out, turns SiteKeep → ACC on (the creator is a system administrator). Audit:
   `autodesk.connected_from_setup`, `autodesk.outbound_enabled`. The report lists the step (applied / partly applied
   when a folder was missing / failed with the reason).

A project created without the step does the same later on **Forma Sync** (connect, then **Two-Way Sync**).

### Directions and what the ACC APIs allow

| | ACC → SiteKeep | SiteKeep → ACC |
|---|---|---|
| Files (per mapping) | New versions in the ACC folder, and in its subfolders that have a SiteKeep folder of the same name, are brought like **Bring from Autodesk** (as the person who made the mapping) | New versions of files in the SiteKeep folder and below whose ISO state the mapping sends (Shared and Published by default; WIP only when ticked) become new versions of the same-named ACC file; subfolders are made in ACC as needed |
| Issues | As before | Create (`POST …/issues`, the project's first active subtype unless one is set), update title / description / status / due date (`PATCH`), new comments (`POST …/comments`) |
| RFIs | As before | Create as a draft (`POST rfis/v3 …/rfis`, title and question). ACC documents no update API, so later SiteKeep changes of a sent RFI stay in SiteKeep |
| Reviews, forms, submittals, locations, users / companies | As before | Not written: reviews and forms are ACC workflows and templates, submittals have no create API, the rest are not ours to change |

ACC has no API to delete an issue, nor to edit or delete a comment, and issues have no priority field.
Only what is created or changed **after** SiteKeep → ACC was turned on goes out (`outbound_enabled_at`).

File upload (Data Management): `POST projects/:id/storage` → `GET …/signeds3upload?parts=&firstPart=` (≤ 25 addresses a
call, 16 MB parts streamed from SiteKeep's storage, one part in memory) → `PUT` to the signed S3 addresses →
`POST …/signeds3upload { uploadKey }` → `POST items` (first version, `items:autodesk.bim360:File`) or `POST versions`
(next ones), `POST folders` for missing subfolders. Metadata: revision, suitability and title go to the ACC custom
attributes of the target folder named Revision / Revizyon, Suitability / Uygunluk / Status Code, Title / Başlık
(`custom-attributes:batch-update`) when the account has them (drop-list values only when allowed); otherwise they stay
in SiteKeep (the push row says `attributes: none`). The Data Management API has no writable description, so nothing is
written there. The file name and the version chain are kept (same item, new version).

### Loop prevention and conflicts

- Every record and file is linked to its counterpart (`external_entity_links`); the link keeps the time each side had at
  the last sync (`syncedLocalAt`, `syncedRemoteAt`). A SiteKeep change is one after `syncedLocalAt`, an ACC change one after
  `syncedRemoteAt`. What SiteKeep wrote to ACC comes back with the time ACC gave it, which is `syncedRemoteAt`: not a change,
  not written back. What came from ACC is written with SiteKeep's own clock and marked: not sent back.
- A file version SiteKeep received from ACC (`autodesk_file_imports`) is never sent; the ACC version SiteKeep made is linked
  with its number, so the next scan in finds it up to date. Issues brought from ACC that were never linked (type
  "… · Autodesk") are never sent.
- Both sides changed since the last sync: the connection's rule decides. **Latest change wins** (default; by `updatedAt`),
  **ACC wins** or **SiteKeep wins** (source first). What the rule cannot settle (the same time on both sides) and what ACC
  refuses (a status its workflow does not allow, a validation error) is listed under **Conflicts** for a person:
  **Keep ACC's**, **Keep SiteKeep's** or **Leave As Is** (`POST …/:cid/conflicts/:id/resolve`, audited). A listed record
  is not synced either way until it is settled.
- Deletions are never mirrored as deletions. Default **Only list it**: a record deleted on one side is listed
  (`deleted_in_acc`, `deleted_in_sitekeep`). **Close it on the other side** (`deletion_policy = close`): an ACC deletion
  closes the SiteKeep issue / RFI, a SiteKeep deletion sets the ACC issue to closed. Files are never deleted on either side.

### Who, privacy, scopes

- **Project manager only.** Every two-way route needs a project administrator (or a system administrator). A change that
  starts sending out (a direction or a mapping) is refused with `409 autodesk_confirm_outbound` until it carries
  `confirmOutbound: true`; the page first shows **what will be sent** (`GET …/two-way/preview`: mapped folders with file counts
  and size, record kinds and their fields, hosts). Audit: `autodesk.outbound_enabled`, `autodesk.outbound_disabled`,
  `autodesk.two_way_updated`, `autodesk.mapping_saved`, `autodesk.mapping_removed`, `autodesk.conflict_resolved`.
- **Privacy Centre.** Writes go through their own connection **Autodesk: sending from SiteKeep to ACC** (`autodesk-push`,
  purpose `entegrasyon:autodesk-gonderim`, hosts `developer.api.autodesk.com`, `*.amazonaws.com`); reads and token calls stay on
  `autodesk`. Turning `autodesk-push` off stops what leaves SiteKeep and keeps ACC → SiteKeep; the kill switch stops both.
  A stopped push is not an error: the file row is `blocked`, the connection shows the reason (`push_error`), nothing is retried
  until it is allowed again.
- **Scopes.** Read-only connections keep `data:read account:read`. A SiteKeep → ACC direction needs `data:write data:create`;
  only then does the sign-in ask for them (the wizard, Connect with `write`, Reconnect). A connection whose sign-in lacks them
  shows **Reconnect (Write Permission Needed)**; pushes answer `409 autodesk_write_scopes` and file rows stay `blocked`.

### Immediate push (Connect 0.16.0)

A new version no longer waits for the next record sync: on the core's version event (SDK 0.39.0 `onVersionAdded`: browser
uploads, OpenCDE and AEC Pilot deliveries, approved review copies, archive copies) Connect queues **one outbound-only
mapping scan** for every connection that would send the file, about 15 seconds later (`PUSH_SOON_DELAY_MS`), so a burst
of uploads (a whole AEC Pilot delivery) is one scan; a waiting scan of the connection takes the request instead (de-duplicated
per connection; the push lands in ACC within about a minute). Every existing condition still holds and is checked again
in the scan: the mapping is enabled and sends out, the folder is covered and its state may be pushed (Shared / Published,
not WIP), the connection has outbound enabled, a sign-in with the write scopes and is not waiting for re-authorisation,
the Privacy Centre allows `autodesk-push`, and the version did not come from ACC (`via: "autodesk"` and imported versions
are never sent back). With an SDK older than 0.39.0 there is no event and the scheduled scan sends the file as before.

### Security classes (Connect 0.16.0)

A file whose security class has **`restrictOutbound`** (the default "Hassas" / Sensitive class) is never pushed to ACC,
whatever the allowed roles of the class (the push runs as the system, not as a person). The scan records it instead:
the push row is `skipped` with `metadata.reason = "security_class"` (and the class code), the conflicts list of the
two-way panel shows "Security class (Hassas) does not allow sending outside" with **Dismiss** only, and the audit log has
`autodesk.push_skipped` once per file version. The push job checks the class again just before the upload (a class raised
after the scan still stops it). When the class is lowered, the next scan pushes the file. Records (issues, RFIs) carry no
security class. See [SECURITY_CLASSES.md](SECURITY_CLASSES.md).

### Jobs

| Kind | Lane | What |
|---|---|---|
| `autodesk_push_records` | interactive, retryable | Issues, comments, RFIs of one connection; one queued at a time per connection |
| `autodesk_mapping_scan` | interactive, retryable | Both directions of the connection's mappings (or only SiteKeep → ACC, `outboundOnly`, for the immediate push): queues file pushes and imports; one queued at a time |
| `autodesk_push_file` | bulk, retryable | One file version (`autodesk_file_pushes`, unique per connection and version) |

They run after each record sync (`afterRecordSync`: ACC's changes first, then SiteKeep's), and on **Send Now**
(`POST …/:cid/push`). Retries (SDK 0.23.0 `retryable`): network failures and 429 / 5xx run again after the core's backoff;
a create that may have reached ACC is found again instead of made twice (issues: a pending link and a search by title since
the attempt; file versions: the storage object is kept on the row and the item's tip is compared with it).

### Routes (project administrators)

`GET|PUT …/:cid/two-way` (directions, rule, policy, kinds, `confirmOutbound`), `GET …/:cid/two-way/preview`,
`GET …/:cid/two-way/folders`, `POST …/:cid/mappings`, `PATCH|DELETE …/:cid/mappings/:mid`, `GET …/:cid/conflicts`,
`POST …/:cid/conflicts/:id/resolve`, `POST …/:cid/push`, `GET …/:cid/pushes`. Wizard (system administrators):
`GET /integrations/autodesk/setup`, `POST …/setup/authorize`, `GET …/setup/catalog`, `GET …/setup/folders`,
`DELETE …/setup/grants/:id`. Tables: migration `0002_connect_two_way` (`autodesk_folder_mappings`, `autodesk_file_pushes`,
`autodesk_conflicts`, `autodesk_setup_grants`; connection columns `record_direction`, `conflict_rule`, `deletion_policy`,
`push_kinds`, `issue_subtype_id`, `outbound_enabled_at/by`, `last_push_at`, `push_error`).

Tests: `apps/server/test/modules/connect/autodesk-two-way.test.ts` (Autodesk fake behind fetch), the module's
`test/two-way.test.ts` (rules), e2e `e2e/specs/forma-setup-wizard.spec.ts` and `forma-sync.spec.ts` (two-way panel).

Open: changes of an RFI after it was sent; issue assignees, locations and custom attributes (users and companies are not
matched to ACC ids yet); comments from ACC are not brought; a SiteKeep file moved out of a mapping is not moved in ACC.

## Documents mirror (Connect 0.13.0)

"**Dokümanları ACC ile eşitle**": the common case of folder mappings in one step, so that a project's Dokümanlar and
the ACC project's documents are the same.

- **Which folders:** one mapping (`mirror = true`, direction `both`) from the project's **root folder** to the ACC
  project's **Project Files** (found by name in any ACC language; another ACC folder can be chosen). Every folder
  below, both ways, with the same structure.
- **SiteKeep → ACC:** every outbound mapping's rules: a version uploaded **after** the mirror was turned on (earlier
  files are not sent), from a folder whose ISO 19650 state the mirror sends (Shared and Published by default; WIP and
  Archive only when ticked; push state `none` = folders without a state, pre-ticked only for a project that uses no
  ISO states, since it would otherwise send nothing), goes as a new version to the same path in ACC (folders made in
  ACC as needed). Needs a sign-in with `data:write data:create`; until then the scan queues no push (none would be
  left "blocked"), the page asks for a new sign-in, and files only come in.
- **ACC → SiteKeep:** ACC files that SiteKeep does not have, and their new versions, come in like Bring from Autodesk
  (as the administrator who turned the mirror on: upload right, naming standard, required attributes apply; a file
  that breaks a rule is listed as a failed import). **The first scan brings what ACC already has**; ACC folders that
  SiteKeep lacks are made under the same parent (needs "manage", audited `folder.created` with
  `source: autodesk_mirror`), 12 levels deep.
- **Conflicts and duplicates:** nothing is overwritten: a same-named file on the other side gets the version as a new
  version; a version that came from ACC is never sent back, and the ACC version SiteKeep made is linked so it is not
  brought back (loop prevention as above). A file changed on both sides at once keeps both versions in its history.
- **Nothing is deleted or moved** on either side; a SiteKeep file moved out of the tree is listed (`moved_out`).
- **When:** after each automatic sync of the connection (its interval: 15 min … once a day, shown and editable with
  the last and next sync), at once when the mirror is turned on, and on **Şimdi Eşitle**.
- **Turning it on** (`POST …/:cid/mirror` with `confirmOutbound`) turns the connection's other mappings off (kept, so no
  file goes to two ACC places), the automatic sync on (a connection whose record sync never ran gets no record kinds:
  only documents move) and is audited (`autodesk.outbound_enabled`, `autodesk.mirror_saved`). `GET …/:cid/mirror/options`
  gives the ACC folders (Project Files first), the default states and how many mappings would be turned off.
- **Offered:** on the connect form (ticked by default; the sign-in then asks for the write scopes and the page turns
  the mirror on when back, `?autodesk=connected&mirror=1`), and on the page for a connection without it (e.g. a
  connection made before 0.13.0 that only brings records).

**In the new-project wizard (Connect 0.13.1).** The "ACC / Forma'ya Bağla" step offers the same option, ticked by
default, with the connect form's text, the explanation and the choices of the page's offer: the ACC folder (Project
Files proposed) and the states (Shared + Published; "Durumu olmayan klasörler" pre-chosen only when the template uses
no ISO states). While it is on, the wizard's Autodesk sign-in asks for write permission and "Next" needs an ACC folder
and a state. Creating the project makes the connection and the mirror (sending on, `autodesk.outbound_enabled` and
`autodesk.mirror_saved` audited) and queues the first scan. Unlike the connect form, the records keep the direction
chosen in the step. Turned off, the step proposes the per-folder mappings (Shared → Shared, Published → Published) as
before.

Tests: `apps/server/test/modules/connect/autodesk-mirror.test.ts` (also the wizard's mirror), the module's
`test/mirror.test.ts` and `test/setup-mirror.test.ts`, e2e `forma-sync.spec.ts` (mirror offer, connect form option,
menu entry) and `forma-setup-wizard.spec.ts` (the wizard's mirror, on and off).

## Reviews with their content (Connect 0.7.0)

Issue #208. Until 0.6.0 an ACC review came in with its title only (one fixed "Autodesk Review" step, the
connection's creator as the starter, no files, numbers in reverse). From 0.7.0:

- **Steps.** `GET …/reviews/:id/progress` per review: step name, status, who acted / claimed / was a candidate,
  end time, due date, notes. The SiteKeep instance gets the step names: the project's review template with ACC's
  workflow name (`GET …/workflows/:id`), else one with the same step names (Yeşilvadi's GLM-* templates), else ACC's
  names under the workflow's name. The current step comes from `currentStepId`; OPEN → running, CLOSED → completed,
  VOID / FAILED → cancelled.
- **Files.** `GET …/reviews/:id/versions` (14 on the example review): name, lineage and version, per-file approval.
  A version is linked to the SiteKeep version brought from it (Bring from Autodesk or a folder mapping; matched by
  the ACC version, else by the linked item holding that version) and listed in `review_files` with ACC's approval
  as its result. A version not in SiteKeep yet is **File Awaited**; each import that finishes links the waiting
  reviews of its connection (`bindWaitingReviews`).
- **People.** createdBy, approvedBy / approvedAt, finishedAt, nextActionBy (claimed, else candidates) and
  currentStepDueDate. ACC users are matched to project members by e-mail (the ACC project users the sync read);
  someone without a match is shown by name only. No placeholder user is made and nobody is shown as the
  connection's creator ("Yönetici").
- **Numbers.** A review keeps SiteKeep's number, so imported and native reviews share one sequence and never
  collide. The numbers the connection's imported reviews hold are given out in ACC's `sequenceId` order (ACC 1 gets
  the smallest), and ACC's own number is shown beside it ("ACC No. 3"). The key stays `ACC-REV-<id>` (link and code).
- **Same record.** A later sync updates the linked review (no duplicates). Reviews written by an older importer
  (no `external`, or an older `external.version`), open reviews and reviews never read in full are read again on
  every sync even when ACC's list did not change, so the three Yeşilvadi reviews are upgraded in place on the
  next sync. Their details are kept beside ACC's list record without changing its content hash.
- **Read-only, no notices.** Everything goes to the core's `reviews.external` (SDK 0.23.0). The instance has no
  assignees and no due date, so imported reviews are never a task, never mailed (#192) or reminded, and no
  delegation hook runs; submit / cancel / reassign answer `409`. ACC has no write API for reviews. The review page
  shows the ACC panel (steps, people, files, who is next and the due date there).

Test: `apps/server/test/modules/connect/autodesk-reviews.test.ts` (3 reviews with a VOID one, 4 steps, 14 versions,
the in-place upgrade of 0.6.0 imports, late file binding, no notices); core `apps/server/test/workflow/review-external.test.ts`.

## Next step: automatic file run (phase 2)

Folder mappings run from Connect 0.7.0 ([above](#two-way-sync-connect-070)); what follows is the earlier design note.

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
