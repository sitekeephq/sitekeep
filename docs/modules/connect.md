# Connect module

SiteKeep Connect contains the enterprise connections:
- record sync with Autodesk Forma / ACC (issues, reviews, forms, RFIs, submittals, locations, users),
- file import through APS,
- two-way sync from 0.7.0: folder mappings in either direction, issues / comments / new RFIs written to ACC, conflict
  rules, and the **Connect to ACC / Forma** step of the new-project wizard ([Forma Sync → Two-way](../features/FORMA_SYNC.md#two-way-sync-connect-070)),
- editing office files in the browser (WOPI for ONLYOFFICE / Collabora),
- Revit `.rvt` models in the model viewer, converted on the server without Autodesk (from 0.5.0),
- from 0.11.0 the capability `connect.autodesk` for the [Autodesk Viewer](autodesk-viewer.md) module: a person's own
  read-only Autodesk sign-in (`data:read viewables:read`, table `autodesk_user_tokens`, migration `0003`) and where a
  SiteKeep file version stands in ACC (imported, pushed, the mapping that would push it); from 0.12.0 also the
  project's ACC connection for the viewer (`projectConnections`, `connectionToken`: the connection's token for the
  viewer's server-side derivative proxy, never sent to a browser). The viewer (0.3.0) no longer uses the per-person
  sign-in; it and its table stay for older viewer releases. From 0.13.0 `filesAccState` (the viewer's model list, in
  bulk),
- from 0.13.0 "Dokümanları ACC ile eşitle": the project's Dokümanlar ↔ ACC Project Files, both ways, same folders, in
  one step on the connect form or the Forma Eşitleme page ([Forma Sync → Documents mirror](../features/FORMA_SYNC.md#documents-mirror-connect-0130);
  migration `0004_connect_documents_mirror`); from 0.13.1 also in the new-project wizard's ACC step (on by default,
  same texts and defaults as the connect form; made when the project is created; the per-folder mappings only when it is
  turned off).

Product description: SiteKeep editions and modules §2, §3.2.
Feature documents: [Forma Sync](../features/FORMA_SYNC.md).

| | |
|---|---|
| Repository | [sitekeephq/sitekeep-connect](https://github.com/sitekeephq/sitekeep-connect) (private); local clone `~/Desktop/7dimensions/sitekeep-connect` |
| Package | `@sitekeephq/sitekeep-ee-connect` (GitHub Packages) |
| Version in this repository | `0.15.0` (`apps/server/package.json`, `apps/web/package.json`) |
| SDK used | `@sitekeephq/sitekeep-sdk` `>=0.23.0 <1.0.0` (0.7.0: wizard step, retryable jobs, `cdeStateOf`, `issueComments`) |
| ID | `connect` (`SITEKEEP_MODULES`) |

The history before the move is in this repository. On the server: `apps/server/src/integrations/autodesk`,
`office/{wopi,locks}.ts` and `admin/forma-sync.ts`; on the web: `apps/web/src/features/integrations/{components/OfficeEdit,pages/OfficeEditor}.tsx`
and `features/admin/{pages/AdminFormaSync,pages/ProjectFormaSync,forma-sync}`.

## Boundary

Office: **viewing and conversion are in the core, editing is in Connect.** What stays in the core and why:
- Office settings (Administration → Office Integration: editor and converter addresses, test) are in the core.
- Office → PDF conversion (ONLYOFFICE, Collabora, Gotenberg, local soffice) is in the core; previews depend on it.
- Discovery and proof validation are in the core.
- The `wopi_locks` / `wopi_tokens` tables are in the core; uploading a new version checks the edit lock.

Without Connect, the "Edit" button and the lock note in the file drawer are hidden. The `/edit/:fileId` page
and the `/wopi` endpoints do not exist either.

Autodesk is entirely in the module. This covers connections, external entities and their links, sync runs, file
imports, the scheduler and resuming interrupted imports. The import
writes to the core's records: issues, reviews, work items, locations. Forms are written through the `field.externalForms` capability;
if Field is missing, they are skipped.

## What is in the package

| Location (in the repository) | Contents |
|---|---|
| `server/index.ts` | Module: migrations, routes, `rootRoutes` (`/wopi`), `start` (sync scheduler, interrupted imports), `tables` |
| `server/autodesk/` | APS client, OAuth (PKCE), document browsing, file import, record sync and projection, routes |
| `server/office/` | WOPI host (`/wopi/files/...`), locks, file editor endpoints (`/files/:id/office`, `/office/session`, `/office/lock`) |
| `server/autodesk/settings.ts`, `admin-routes.ts` | APS app settings (saved settings win over `AUTODESK_*`), `GET /admin/forma-sync`, settings and Test Connection (0.6.0) |
| `server/forma-sync.ts` | Folder-mapping sample screen, only with `CONNECT_FORMA_DEMO=1` |
| `server/schema-tables.ts` | `autodesk_connections`, `external_entities`, `external_entity_links`, `integration_sync_runs`, `autodesk_file_imports` |
| `web/` | Forma Sync page and Administration section, editor page, "Edit" button, lock note (`connect.ui`) |
| `migrations/0000_connect` | Own journal `drizzle.__drizzle_migrations_connect`; idempotent, from the core's 0031, 0040, 0041 |
| `migrations/0001_connect_reauth_region_sync` | `reauth_reason`, `reauth_notified_at`, `authorized_by`, `region`, `region_source`; sync runs: `kinds`, `full` (0.6.0) |
| `migrations/0002_connect_two_way` | Two-way: connection directions, rule, policy, push kinds, `outbound_enabled_at/by`; `autodesk_folder_mappings`, `autodesk_file_pushes`, `autodesk_conflicts`, `autodesk_setup_grants` (0.7.0) |
| `server/autodesk/{setup,two-way-routes,push-records,push-files,links}.ts`, `shared/two-way.ts` | Wizard step and sign-in, two-way routes, record and file pushes, sync marks and conflicts, shared rules (0.7.0; `shared/` is built to `dist/shared`) |

## Revit models

From Connect 0.5.0 an uploaded `.rvt` opens in the model viewer like an IFC
([model formats](../features/MODEL_FORMATS.md)). The module lists `rvt` in `modelFormats` / `modelExtensions`; its
converter (`server/model/rvt.ts`) runs [rvt-rs](https://github.com/DrunkOnJava/rvt-rs) `rvt-ifc` (Apache-2.0) as a
separate process, nothing leaves the server:

1. `rvt-ifc <file> -o <temp.ifc> --diagnostics <temp.json>`; the program is found at `SITEKEEP_RVT_IFC_PATH`,
   `/usr/local/bin/rvt-ifc` or on `PATH`. The Docker image installs a pinned release of our fork
   [sitekeephq/rvt-rs](https://github.com/sitekeephq/rvt-rs) (upstream plus our fixes; Dockerfile stage `rvtrs`;
   not in Community images).
2. Placeholder objects without geometry of their own (RPC trees, people: generic objects whose body is only a
   bounding box) keep their element but lose the box, which would otherwise hide the building (`hidden`).
3. The diagnostics give the Revit release, its support level in rvt-rs and the elements drawn as boxes
   (`approximated`); the file panel shows them.
4. Limits (0.5.1): the converter runs under `ulimit -v` (`SITEKEEP_RVT_MEMORY_MB`; the app and the
   database share the server); `--allow-partial` opens a model with a part larger than the reader's limits
   (256 MB per stream) marked "incomplete"; an export without any element is refused with a message instead of
   an empty model.
5. Since 0.10.0 (sitekeep-internal#322): unset, the memory cap is a quarter of the server's memory between 2048 and
   4096 MB (16 GB server: 4096). A model with a part over the stream limit is read a second time with
   `--large-model`; if that does not fit (memory, time) the first, incomplete model is kept when it has elements.
   The "no element" and memory messages tell people to export the model to IFC in Revit and upload that.
   Each conversion reports its time and the converter's peak memory (Linux), kept on the version
   (`ifcSummary.source.durationMs` / `peakMemoryMb`, `ifcSummary.conversion`) and shown in the file panel.
6. Since 0.13.2 void-only elements (`SavedMeshRefusal` = `no_saved_mesh`: tunnel and shaft voids, cutting boxes)
   lose their solid box too. Since 0.13.3 `ModelFormat.geometry` (`rvtGeometry`) tells per element of the element
   index how rvt-rs drew it ("exact", "hidden" or a reason: `box`, `beam_box`, `beam_section`, `wall_extent`),
   from the properties rvt-rs writes in `RvtElementRecordGeometry`; the core marks those elements in the viewer
   ("Yaklaşık geometri: Göster / Vurgula / Gizle") and shows "Geometri %… tam" per version
   ([model formats → approximate geometry](../features/MODEL_FORMATS.md#how-it-works)). The `approximated` count of
   step 3 stays as it was; it also counts floors whose outline was read (on Autodesk's 2024 Core Interior sample
   392 of 970 elements, where the per-element count finds none approximate).

Trial on 56 real project files (18.11.2026, Revit 2027, 1–354 MB): every file converted in 2–79 s,
at most 1.06 GB of memory; structure (columns, beams) and MEP pipes come with real shapes, architecture partly
as boxes; the 354 MB site model opens incomplete; two MEP files give no element (Revit 2027 is "experimental" in
rvt-rs). Stored `.rvt` versions are converted at start-up ([model formats](../features/MODEL_FORMATS.md)).
The module reports the installed `rvt-ifc` version (`ModelFormat.version`, from Connect 0.5.2 / SDK 0.18.0): after an
rvt-rs update the core converts the models again and retries failed ones once; the converted IFC is kept and can be
downloaded from the file panel. On-prem settings: [Revit models](../onprem/docker-compose.md#revit-models-enterprise).
What is still open (clash/IDS/quantities for `.rvt`, Autodesk imports of `.rvt`):
[model formats → open work](../features/MODEL_FORMATS.md#open-work).

Quality by release (trial 18.11.2026 on Autodesk's sample projects): 2023–2027 projects give typed elements with
their saved shapes (92 % on the 2024 advanced sample, 78 % on the 2023 basic one), 2022 and older mostly boxes
("experimental" in the file panel). Typical models
convert in 1–8 seconds with under 0.5 GB of memory. Without the program a version fails with a message that says
how to install it.

What a converted model does: model viewer, "Modele sor" and model queries, version comparison, model markups,
the models report dataset. What still needs an IFC file: model sets (federation, clash), IDS checks, parameter
changes (they write the IFC; the file panel hides the button for `.rvt`), quantities and 4D/5D links.
End-to-end test with the real program: `e2e/specs/revit-model.spec.ts` (`RVT_SAMPLE`, `SITEKEEP_RVT_IFC_PATH`).

## Where it connects to the core

| Core | How |
|---|---|
| Routes; `/wopi` | `ServerModule.routes`, `rootRoutes` |
| Background jobs | `ServerModule.start` (new): when the server starts, after the job queue; stopped on shutdown |
| File drawer: Edit, lock | web `connect.ui` (`useFileOffice`, `OfficeEditButton`, `OfficeLockNote`) |
| Administration → Forma Sync | `connect.ui.AdminFormaSyncSection`; the tab appears only when installed |
| Project pages `edit/:fileId`, `forma-esitleme` | `WebModule.projectRoutes`; `LEGACY_URLS.module` |
| Field forms | `field.externalForms` |
| Model viewer for `.rvt` | `ServerModule.modelFormats`, `WebModule.modelExtensions` (SDK 0.17.0) |
| Privacy Centre → External Connections: `autodesk` | `registerPrivacyConnection` (SDK 0.15.0); older releases are declared by the core (`privacy/legacy-connections.ts`) |
| Privacy Centre: `autodesk-push` (SiteKeep → ACC) | `registerPrivacyConnection` (0.7.0) |
| New-project wizard: Connect to ACC / Forma | `ServerModule.projectSetup`, `WebModule.projectSetupSteps` (SDK 0.23.0) |
| Two-way jobs | `register(kind, handler, { lane, retryable: true })` (SDK 0.23.0) |
| Immediate push of new versions | `onVersionAdded` (SDK 0.39.0, Connect 0.16.0): an outbound-only mapping scan about 15 s later, coalesced per connection |
| Security classes | `tree.fileClass(file).restrictOutbound` before every ACC push (skipped, `security_class` conflict, audit `autodesk.push_skipped`); WOPI: `hideFromOthers` → 404, `restrictDownload` → `DisableExport` / `DisablePrint` (Connect 0.16.0) |

## Tests

| Location | What |
|---|---|
| `sitekeep-connect`: `npm test` | Boundary check, Forma Sync status rules |
| `apps/server/test/modules/connect/` | Autodesk sync and file import, two-way (`autodesk-two-way.test.ts`), WOPI and Office settings |
| `apps/server/test/platform/admin-status.test.ts` | Forma Sync endpoint with `hasConnect` |

## What stays in the core

No open work (10.11.2026). The following stay in the core on purpose or are shared with other modules:

- Office settings and Office → PDF conversion are in the core; `/wopi/convert/:ticket/:name`, from which ONLYOFFICE downloads the source file, also belongs to the core (`office/routes.ts`; before Connect 0.3.2 it was in Connect, and ONLYOFFICE conversion did not work in an install without Connect). Scenario without Connect: `apps/server/test/integrations/office-conversion.test.ts` (settings, Gotenberg, ONLYOFFICE). The WOPI editor belongs to Connect (`wopi.test.ts`).
- Forma Sync types are in the package (`shared/forma-sync.ts`); Autodesk and Office DTOs are in the core. Strings are in the module (`locales/`); the `office` keys for the core's Office settings and conversion are in the core.
- `scripts/import-autodesk.ts` (document snapshot import script) is in the core and does not depend on Autodesk module code.
