# Modules

The boundary between the SiteKeep core (Community) and the paid modules (Enterprise). Product side:
SiteKeep editions and modules. This document covers the code side,
that is, how a module connects to the core.

The target is the same layout we use for the viewer: each module is developed in its own repository,
published as a versioned package and pulled into the application at a pinned version
([bim-viewer](../architecture/structure.md#221-external-private-package-sitekeephqbim-viewer)).

## Status

| Module | Repository | Package | Version in this repository | Status |
|---|---|---|---|---|
| **Cost**: contracts, progress payments (hakediş), quantity take-off (metraj), 2D take-off, 5D, Suggest Items | [sitekeep-cost](https://github.com/sitekeephq/sitekeep-cost) (private) | `@sitekeephq/sitekeep-ee-cost` | `0.11.0` | Separate repository, GitHub Packages. [Details](cost.md) |
| **Field**: form templates, forms, approval workflow, form PDFs | [sitekeep-field](https://github.com/sitekeephq/sitekeep-field) (private) | `@sitekeephq/sitekeep-ee-field` | `0.12.0` | Separate repository, GitHub Packages. [Details](field.md) |
| **Coordinate**: clash tests, parameter change | [sitekeep-coordinate](https://github.com/sitekeephq/sitekeep-coordinate) (private) | `@sitekeephq/sitekeep-ee-coordinate` | `0.8.0` | Separate repository, GitHub Packages. [Details](coordinate.md) |
| **Planning**: Schedule (P6, MS Project, Excel), CPM and authoring, time–distance view, resources, payments schedule, KPIs, versions, 4D | [sitekeep-planning](https://github.com/sitekeephq/sitekeep-planning) (private) | `@sitekeephq/sitekeep-ee-planning` | `0.9.0` | Separate repository, GitHub Packages. [Details](planning.md) |
| **AI**: providers, Ask the project, task queue, MCP | [sitekeep-ai](https://github.com/sitekeephq/sitekeep-ai) (private) | `@sitekeephq/sitekeep-ee-ai` | `0.7.0` | Separate repository, GitHub Packages. [Details](ai.md) |
| **Manage**: RFI, submittals, meetings, correspondence tools, Drop and save | [sitekeep-manage](https://github.com/sitekeephq/sitekeep-manage) (private) | `@sitekeephq/sitekeep-ee-manage` | `0.8.0` | Separate repository; the Works engine is in the core. [Details](manage.md) |
| **Connect**: Autodesk Forma / ACC sync and file import, Office editing in the browser (WOPI) | [sitekeep-connect](https://github.com/sitekeephq/sitekeep-connect) (private) | `@sitekeephq/sitekeep-ee-connect` | `0.13.0` | Separate repository; Office conversion is in the core. [Details](connect.md) |
| **Autodesk Viewer**: the Autodesk APS Viewer with extensions (IoT, railway environment, phasing, Revit systems, Excel, viewer in viewer, room locator) for files in ACC, opened from Dokümanlar, through the project's ACC connection | [sitekeep-autodesk-viewer](https://github.com/sitekeephq/sitekeep-autodesk-viewer) (private) | `@sitekeephq/sitekeep-ee-autodesk-viewer` | `0.4.0` | Separate repository, GitHub Packages; needs Connect. [Details](autodesk-viewer.md) |
| **Platform**: report dashboards (builder with AI, templates, HTML editor; dashboard frame and charts; sharing, versions, PDF snapshots); approval delegation (vekâlet) | [sitekeep-platform](https://github.com/sitekeephq/sitekeep-platform) (private) | `@sitekeephq/sitekeep-ee-platform` | `0.9.0` | Separate repository; the report datasets, queries, fixed lists and CSV are in the core. [Details](platform.md) |

| Package | Source | Version |
|---|---|---|
| `@sitekeephq/sitekeep-sdk` | this repository, `packages/sdk` | `0.39.0` |

The version rows are kept in line with `apps/server/package.json` and `apps/web/package.json` (`module-boundary.test.ts` requires pinned versions).

Steps (each a separate PR, tests green):

1. **SDK and boundary:** the module connects to the core only through the SDK; the core knows the module only from the module list. Behaviour does not change. (Cost: #24)
2. **Package:** the module becomes `packages/ee-<id>`: server, web, schema, migrations. The core loads it by package name; CI builds and tests without modules (Community). (Cost: #26)
3. **Repository:** `sitekeephq/sitekeep-<id>` (private); the package is published to GitHub Packages, this repository uses it at a pinned version, and `packages/ee-<id>` is deleted.

## Parts

| Part | Location | What |
|---|---|---|
| SDK (core side) | `apps/server/src/sdk/index.ts`, `apps/web/src/sdk/index.ts` | The only surface a module can use from the core |
| SDK package | `packages/sdk` → `@sitekeephq/sitekeep-sdk/server`, `/web`, `/shared` | The only name modules import. At runtime it forwards the object bound by the core (`server.js`, `web.js`, `shared.js`, generated). The published package contains the core's type declarations (`types/`, `.d.ts` only) |
| Binding | `apps/*/src/sdk/bind.ts` | Puts the SDK and `packages/shared` on `globalThis[Symbol.for("sitekeep.sdk.server" / ".web" / ".shared")]`; loaded before the modules |
| Module list | `apps/server/src/app/modules.ts`, `apps/web/src/app/modules.ts` + `apps/web/sitekeep-modules.ts` | Loads the modules in `SITEKEEP_MODULES` by package name |
| Module | `sitekeep-<id>` repository → `node_modules/@sitekeephq/sitekeep-ee-<id>` | `dist/server`, `dist/web/index.js`, `migrations/`, `locales/` (strings, [i18n §9](../architecture/i18n.md)); `exports`: `./server`, `./web`, `./internal/*` (core tests only) |

Why this bridge: a module package must build without knowing the core's source, but at runtime it must
share the same objects as the core (report registry, capabilities, React contexts, i18n).
It is the same pattern as VS Code extensions and the `vscode` module.

## Which modules are installed

`SITEKEEP_MODULES` is a comma-separated list of module IDs:

| Value | Result |
|---|---|
| undefined | All installed module packages (`node_modules/@sitekeephq/sitekeep-ee-*`). Modules are **optional** dependencies in `apps/server` and `apps/web` (`optionalDependencies`): an install that cannot reach the packages (`npm ci` without credentials) skips them and starts as Community |
| `""` (empty) | None: **Community** |
| `cost` | Cost only |

The server reads it at runtime. The web build bundles the installed module packages (Vite; if `SITEKEEP_MODULES` is
set at build time, only those); at startup the app asks the server which ones it runs (`GET /api/v1/app-info`,
also open before login) and enables only their pages, menus, capabilities and strings (`app/modules.ts`). This way
the server (later, the licence) decides which modules are enabled in a single Enterprise image. The `community` job in CI
deletes the module packages after install and leaves `SITEKEEP_MODULES` undefined (the real state of an install
without modules); it runs the server and web tests, and module tests (`apps/*/test/modules/<id>`) are skipped in that job.
Core tests that rely on a module's internal code load the module only if it is installed (`hasAi ? await import(...)`).

## Boundary rules

- A module uses the core **only** through `@sitekeephq/sitekeep-sdk/server`, `/web` and `/shared`; it does not import `@sitekeep/*` packages directly.
- It does not leave its package via relative paths and does not import another module. Anything one module needs from another is offered as a **capability** and is optional.
- The core **never** imports a module's code; `app/modules.ts` loads modules by package name.
- Enforced by tests: on the module side in the module repository (`scripts/check-boundary.mjs`); in this repository `apps/server/test/architecture/module-boundary.test.ts` (the core does not import module code, modules are pinned packages) and `sdk-shim.test.ts` (the SDK package forwards the same names as the core's SDK and `shared`).

## ISO 19650 enforcement

When a project enforces the ISO 19650 transitions (`project_cde_settings.enforce_transitions`, opt-in per
project, D-8; [CDE states](../features/CDE_STATES.md#transitions)), the SDK functions modules use for writing
apply the transition table, with unchanged signatures:

- `assertDirectWriteAllowed` and `folderGate` refuse (or report as gated) a folder whose state is not
  written directly: with the ISO 19650 table, everything except Work in Progress. `GateInfo` has an optional
  `message` with the reason.
- `addVersion` refuses a new file or version in such a folder (403), whatever `source` the module passes.

Effects: a Connect import into Shared or Published is refused (import into WIP and send the files for review),
WOPI saving a document in Shared / Published is refused, Field and Manage writes into those states are refused.
Project administrators are refused too; they use the override route with a reason. Projects that do not
enforce the rules behave exactly as before. A module that must write outside WIP asks the user to go through
a review, or targets a WIP folder.

## Module contract

Server (`sdk/module.ts`), the default export of the package's `./server` entry:

```ts
export default defineServerModule({
  id: "cost",
  migrations: path.join(packageRoot(), "migrations"), // own journal: drizzle.__drizzle_migrations_cost
  locales: path.join(packageRoot(), "locales/server"), // server strings, added to the core's namespaces
  async routes(api, deps) { … },          // routes under /api/v1
  async reminders(db, now) { … },          // daily reminder round, returns { dueSoon, overdue }
  taskSources: [paymentTasks],             // contribution to the "My Tasks" list
  async rootRoutes(app, deps) { … },       // endpoints outside /api/v1 with their own authentication (AI: /mcp)
  devTools: { cde_dev_ai_eval: devAiEval }, // developer tools (CDE_DEV_TOOLS=1)
  async start({ db, jobs, log }) { … },     // background jobs at startup (Connect: sync scheduler); returns a stop function
  modelFormats: [{ extensions: ["rvt"], label: "Revit", toIfc, version }], // formats converted to IFC for the model viewer (Connect; SDK 0.17.0, `version` 0.18.0)
});
```

Report datasets are registered while the module loads, with `reportDatasets.register(...)`. The optional `tables` exposes the module's tables to developer tools only (`moduleTable("field", "forms")`; demo data, reset, scripts); feature code uses capabilities. When the database
opens, the core's migrations run first, then those of each installed module (`db/index.ts`).

Web (`sdk/module.ts`), the default export of the package's `./web` entry:

```ts
export default defineWebModule({
  id: "cost",
  projectRoutes: [{ path: "contracts", element: <ContractsPage /> }, …], // under /projects/:pid/
  projectNav: [{ group: "planning", to: "contracts", labelKey: "…", icon: "doc" }, …],
  capabilities: { cost: { CostDialog, cashflow, … }, "cost.takeoff": { get, add } },
  modelExtensions: ["rvt"],                 // opened with the model viewer; the server side converts them (Connect)
});
```

`modelFormats` / `modelExtensions` ([model formats](../features/MODEL_FORMATS.md)): a version of such a file is
converted to IFC by the module, then takes the IFC path unchanged (viewer derivative, element index, comparison,
"Modele sor"). Only while the module is on; without it the file stays a plain file. The optional `version()` (SDK
0.18.0) returns the installed converter in the same form as `toIfc`'s `tool` ("rvt-rs 0.25.0"): the core then converts
models from another converter version again at start-up and retries failed ones once per converter version.

### Notification channels (SDK 0.19.0)

The core e-mails review steps and work items ([workflow e-mail](../features/WORKFLOW_EMAIL.md)). A module adds a
channel (Teams, Slack, webhook) or a digest with `registerNotificationChannel`, called while the module loads:

```ts
const off = registerNotificationChannel({
  id: "digest",                                   // unique
  claims: (recipient, event) => chosenDigest(recipient.userId), // optional: true = the core sends this person no immediate e-mail
  async deliver(event) { … },                     // every typed event, once, with all recipients
});
```

`NotificationEvent`: `kind`, `type` (`assigned` | `due_soon` | `overdue` | `outcome`), `projectId`, `projectCode`,
`link` and the absolute `url`, `dueDate`, `actorId`, `recipients` (`userId`, `name`, `email`, `language`, `emailEnabled`:
the person's choice, project default applied; the actor, disabled and pending users are already left out) and
`text(language)` for the title and body. A throw is logged and never breaks the workflow. A channel registered by a
module that is off is not called. The channel makes its own outbound calls through `moduleOutboundFetch` with a
connection declared by `registerPrivacyConnection`.

### Project export parts (SDK 0.34.0)

`projectExport` adds the module's records to the full [project export](../features/PROJECT_EXPORT.md#module-parts)
under `modules/<id>/`:

```ts
export default defineServerModule({
  id: "field",
  projectExport: {
    schema: "sitekeep.field-export/1",          // the folder's own format; bump when a field changes meaning
    version: "1.4.0",                           // the module package (manifest modules[].version)
    async estimate(ctx) { return { items, bytes, counts } },   // the Export tab's preview and the size check
    async contribute(ctx, out) {
      out.json("index.json", async () => ({ … })); out.index("index.json");
      out.csv("templates/FWK/forms.csv", header, async function* () { … });
      out.storageFile("forms/FWK-001/attachments/001-photo.png", storageKey, { size });
      out.count("forms", n);
    },
  },
});
```

`ctx` holds `db`, `storage`, `access` (the requester), `scope` (`full` for a system administrator, `visible`
for a project administrator: apply the module's own visibility rules), `canSeeFolder(id)` (folder
permissions and the task team WIP rule, as for the core's files), `versionPath(versionId)` (the path of a
file version in the package, or null), `lang` and `generatedAt`. Entries are produced one after the other
as the ZIP is written: build each inside its function and stream large ones (`lines`, `csv`, `stream`,
`storageFile`); `csv` writes the core's CSV (BOM, `;`, CRLF, formula guard). A throw in `contribute`
leaves only `modules/<id>/EXPORT-FAILED.txt` and marks the part `failed`; a throw while an entry is being
written fails the export. Invalid or duplicate paths are refused. `count` may be called while entries are
written (the manifest is written last). Every loaded module is asked, also one whose licence lapsed.

### A person's own Autodesk sign-in; files in ACC (SDK 0.31.0, 0.32.0)

Capability `connect.autodesk` (server, Connect 0.11.0) gives another module a person's **own**, read-only Autodesk
sign-in (`data:read viewables:read`), so it shows only what that person may see in ACC; Connect keeps the tokens
(encrypted, refreshed) and owns the one APS callback:

```ts
const acc = capability("connect.autodesk");          // undefined without Connect
await acc.status(deps, userId);                       // { configured, signedIn, defaultRegion }
await acc.userToken(deps, userId);                    // { accessToken, expiresAt, scopes } | null
await acc.signIn(deps, reply, { userId, projectId, returnTo: "/projects/<id>/viewer?motor=autodesk" }); // { authorizeUrl }
await acc.signOut(deps, userId);
await acc.fileOrigin(db, projectId, fileId, versionId); // ACC hub, project, item, version, region | null
await acc.fileAccState?.(db, projectId, fileId, versionId); // SDK 0.32.0: { origin, push, mapping }
// Connect 0.12.0 (not in the SDK's type yet: check they exist):
await acc.projectConnections?.(deps, projectId);      // [{ id, state: ready|needs_reauth|no_token, accProjectName, region }]
await acc.connectionToken?.(deps, projectId, connectionId); // { accessToken, expiresAt, region }; server-side only
// Connect 0.13.0: fileAccState of many file versions in a fixed number of queries, keyed by version id.
await acc.filesAccState?.(db, projectId, [{ fileId, versionId }]); // Map<versionId, { origin, push, mapping }>
```

Since Connect 0.12.0 `fileOrigin` also names the connection (`connectionId`) the import or push went through, and the
Autodesk Viewer (0.3.0) reads ACC with that connection on the server (its derivative proxy) instead of a person's own
sign-in; the connection token must never be sent to a browser. The per-person members stay for viewer 0.2.x.

`fileAccState` (SDK 0.32.0, optional) tells where a version stands in ACC: its origin (imported, linked or pushed by a
folder mapping), the latest push of this very version with its status and error, and the mapping (SiteKeep → ACC)
that covers the file's folder, with whether it sends the folder's ISO 19650 state. It only reads; nothing queues a
push or a translation. `OpenButton` takes `localViewFailed` (SDK 0.32.0): the core's own model conversion of the
version failed (for example a Revit release rvt-rs cannot read), so ACC's derivative is the way to view it.

Web capability `autodeskViewer.file` (Autodesk Viewer module): `OpenButton` ({ projectId, fileId, versionId }) in the
file drawer's actions. It asks its module whether the file came from ACC and renders nothing otherwise.

### Approved quantities to the programme (SDK 0.34.0)

Capability `planning.progress` (Planning 0.8.0): `replaceSource(db, { projectId, source: "form", sourceId, sourceRef,
userId, entries })` replaces every progress entry of one record (a Field form) with `entries`
(`PlanningProgressEntry`: activity code, date, chainage from–to in km, quantity, unit; none removes them) and rolls the
programme up again: actual quantity, % complete against the planned quantity, actual start and finish
([time–distance](../features/TIME_DISTANCE.md#progress-entries)). It is idempotent, so approving a form again never
counts twice. Field 0.12.0 calls it when a progress form is approved and when its approval is revoked; without Planning
nothing is sent. Field and Planning both carry the type locally, so they build against older SDKs; no minimum SDK
version is needed.

### Bridge kinds: sharing into another project (SDK 0.34.0)

A module offers more things a project administrator may share read-only into another project through a
[bridge](../features/PROJECT_BRIDGES.md#module-kinds-sdk-0340): `ServerModule.bridgeKinds` (`BridgeKindProvider`: `kind`,
`label`, optional multiple-choice `options`, `sources`, `describe`) and `WebModule.bridgeKinds` (`{ kind, View }`). The
core makes, lists, revokes and audits the bridge; the module serves the reading routes under
`/projects/:pid/bridges/:bid/…`, opening the bridge with `openBridge(db, { projectId, bridgeId, user, kind })` (404
unless it is active, of that kind, its module on, its maker still an administrator of the source) and reading only the
bridged record with the returned `maker` access; `auditBridgeAccess` writes each read in both projects with
`via: "bridge"`. Platform: `platform.dashboard`; Field: `field.forms` (their first releases on SDK 0.34.0). SDK 0.34.0 exports `openBridge`,
`auditBridgeAccess` and the types `OpenBridge`, `BridgeKindProvider`, `BridgeKindOption`, `BridgeKindContext`,
`BridgeKindRecord` (server) and `WebBridgeKind` (web); a module needs `>=0.34.0`.

### Date fields in the interface language (SDK 0.37.0)

`DateInput` (web) replaces `<input type="date">`: the browser's date field shows its date in the browser's or the
operating system's format ("dd.mm.yyyy" on a Turkish Mac in the English interface), `DateInput` in the interface
language's (`05/01/2026` in English, `05.01.2026` in Turkish) and reads typed dates in that order with any separator or
as ISO. The value stays `"YYYY-MM-DD"` or `""`; `onChange(value)` gets a complete date or `""`. A calendar button opens the
browser's picker. A module needs `>=0.37.0`. 0.37.1 adds `suggestIssueType` (shared: a BCF topic type as our issue type,
"Clash" → Koordinasyon).

### New versions as an event (SDK 0.39.0)

`onVersionAdded(listener)` (server) returns an unsubscribe function; the listener gets `VersionAddedEvent`
`{ projectId, folderId, fileId, versionId, version, name, via }` after every new file version the core stores: uploads and
new versions (`afterVersionAdded`, also OpenCDE / AEC Pilot deliveries with `via: "opencde-documents"`), approved review
copies (`via: "review_copy"`) and archive copies (`via: "archive"`). Listeners run after the request, asynchronously; an error is
logged and does not reach the upload. Connect 0.16.0 uses it for the immediate push to Autodesk; a module on an older SDK
finds no `onVersionAdded` and keeps its scheduled work (check `"onVersionAdded" in sdk` when the module supports both).

### Revit views of a converted model (SDK 0.38.0)

`ModelSourceInfo` (what `ModelFormat.toIfc` returns) has two optional fields: `viewsFile`, a file the converter wrote
beside the IFC (same folder) listing the model's 3D views, which the core stores with the model
(`ifcSummary.source.viewsKey`, `GET /projects/:pid/versions/:vid/views`) and removes; and `views` (`ModelViewsInfo`:
`defaultView`, `defaultSource` `"publish" | "starting" | "{3D}" | null`, `count`, `published`), kept in
`ifcSummary.source.views`. Connect 0.15.0 fills both for Revit (rvt-rs `--views-json`); a module on an older SDK can
return them too (the type only names them).

### OAuth on the hosted MCP endpoint (SDK 0.36.0)

`mcpAuthorize(deps.oauth, req)` (server) decides who may use `/mcp`: a personal API token (read / write by its scope) or
an OAuth token with `mcp:read` / `mcp:write` bound to no resource, `/mcp` or the whole server; otherwise the `401` / `403`
`WWW-Authenticate` challenge with `resource_metadata` to send. An OAuth token has no `/api/v1` access of its own, so the
module calls the REST API through `deps.askBridge.openMcp(user, "read" | "write")` and `bridgedCall`. Shared:
`MCP_OAUTH_SCOPES`, `oauthMcpAccess`. AI 0.7.0 uses them and needs `>=0.36.0`.

### What an empty report value reads as (SDK 0.35.0)

A dataset field may carry `blank` (a message or text; `UNASSIGNED` from the core is the shared "Unassigned" / "Atanmamış"): what an
empty value of that field reads as in report charts and tables. It is in the field catalog (`ReportFieldDto.blank`, in the reader's
language) and `reportBlankLabels(datasets, names)` (shared) collects it per field for the dashboard frame. Without it the report
shows its general "Not set" / "Belirtilmemiş". Optional: a module that sets nothing needs no minimum SDK version; one that reads
`blank` or calls `reportBlankLabels` needs `>=0.35.0`.

### Model Görüntüleyici's tabs (SDK 0.33.0)

Web capability `autodeskViewer.tab` (Autodesk Viewer module 0.2.0): `ViewerTab` ({ projectId }). With it, Model
Görüntüleyici (`/projects/:pid/viewer`) shows two tabs, "IFC (OpenBIM)" (the core's viewer) and "Autodesk"; without it
the page is the IFC viewer alone. The open tab is in the address (`?motor=ifc|autodesk`); without `motor` an address of
one viewer opens it (`v`, `issue`, `clash`… → IFC; `urn` → Autodesk), else the person's last tab (browser storage,
per user), else IFC. Only the open tab is mounted, so switching frees the other viewer (WebGL, frame, listeners). A tab
keeps its own state in the address and leaves the other parameters alone. `modelViewerPath(projectId, motor,
params)` (web SDK) gives a tab's address; the old `/projects/:pid/autodesk-viewer?…` redirects to
`viewer?motor=autodesk&…`.

### Records linked to an outside system (SDK 0.30.0)

Capability `connect.externalLinks` (Connect 0.9.2): `linkedIds(db, nativeType, ids)` returns the ids of the SiteKeep
records (`"issue"`, `"work"`, …) that have a link to Autodesk ACC (`external_entity_links`). The core sends no
assignment e-mail for such issues (in-app only; ACC mails its people); without Connect nothing is linked. `notify()`
takes `mail: false` for an in-app-only notification (no e-mail, no notification channel).
`NotificationEvent` also carries `projectName` and `actorName` (who assigned or sent it).

### Field hints and decimal inputs (SDK 0.28.0)

The web SDK exports `FieldLabel` and `hintId` (a label with a "?" hint beside it, as on the New Issue form; give the
field `aria-describedby={hintId(id)}`), `DecimalInput` (a number field that takes "," or "." and shows the value with
the interface language's separator) and `parseDecimal` / `decimalText` (the same rules for a module's own inputs).
Field 0.11.0 uses `FieldLabel` on the new form dialog and needs SDK 0.28.0 (issue #307).

### Imported review files: how they were linked (SDK 0.27.0)

`ReviewExternalInfo.files[]` gains two optional fields: `match` (`"version"` the very ACC version, `"copy"` the copy
ACC made on approval, `"item"` the same ACC file in another version, SiteKeep's latest linked) and `linkedVersion`
(the SiteKeep version number). The review page tells "SiteKeep'te v5 (bu sürüm SiteKeep'te yok)" for `"item"`.
Connect 0.9.0 fills them (issue #208).

### Form photos, issue ↔ form links, company columns (SDK 0.26.0)

`field.forms` gains three optional members: `photos(db, access, limit)` (photo answers of the project's forms for the
Fotoğraflar gallery, `FormPhoto`), `photo(db, access, attachmentId)` (one of them, for the tag rights) and
`issueForms(db, projectId, issueId)` (the form items an issue was opened from, `FormIssueRef`; the issue page lists
them under "Bağlı Formlar", `GET /projects/:pid/issues/:iid/forms`). An older Field leaves them out: the gallery has
no form photos and the issue page no forms. `TABLE_COLUMN_TYPES` gains `company` (a company of the project, value: its
id). Field 0.10.0 uses all of them.

### List column chooser (SDK 0.25.0)

`ColumnChooser` and `useColumnPrefs` from `@sitekeephq/sitekeep-sdk/web` are the one "Sütunlar" control of the
core's lists (documents, issues, works). A module list uses them too, so every list looks and behaves the same:

```tsx
const columns: ColumnDef[] = [{ key: "number", label: t("…"), fixed: true }, { key: "due", label: t("…") }];
const cols = useColumnPrefs(`forms.columns.${project.id}`, columns, ["due"]); // JSON array of shown keys
<ColumnChooser columns={columns} shown={cols.shown} onToggle={cols.toggle} onReset={cols.reset} />
```

`fixed` columns are always shown and not listed. Keep the list's existing storage key so saved choices survive.
A module that needs it requires SDK `>=0.25.0`.

### Assigned forms on Bugün (SDK 0.24.0)

`FormSummary` (the `field.forms` capability) gains the optional `dueDate` (YYYY-MM-DD) and `assigneeUserId`. Bugün
shows the user's draft forms (made by them and not assigned to somebody else, or assigned to them) with the due
date, and counts a form with a due date among the overdue and upcoming rows. Field 0.8.0 fills the fields; an older
Field leaves them out and the rows show no date. No minimum SDK version is needed.

### Set-up wizard steps (SDK 0.23.0)

A module may add a step to the project set-up wizard ([wizard](../features/PROJECT_SETUP_WIZARD.md#module-steps)), shown
after the ISO 19650 rules step and before the summary. The core never names the module: the web step and the server
side meet by the step `id`.

```ts
// web: defineWebModule({ projectSetupSteps: [...] })
{
  id: "connect.autodesk",
  titleKey: "integrations:setupStep.title", leadKey: "integrations:setupStep.lead",
  available: async () => …,             // offered on this server? (a throw = not offered)
  Component: AccSetupStep,               // props: value, onChange(value), context { language, projectCode, projectName, folders[{ path, state }], returnPath }
  problems: (value, t) => [],            // texts that block "Next"
  summary: (value, t) => [["ACC", "…"]], // lines of the summary step
}
// server: defineServerModule({ projectSetup: [...] })
{
  id: "connect.autodesk",
  async check({ db, user, value, lang, language, folders }) { return { errors: [], warnings: [] }; }, // the dry run
  async apply({ deps, projectId, projectCode, folders /* with ids */, value, user, lang }) { return { status: "applied", notes: [] }; },
}
```

- The value lives in the wizard's browser draft (`extensions[id]`, JSON) and goes to the server in the request's
  `extensions` object (`POST /projects/setup/preview`, `POST /projects/from-template`). The core does not validate it.
- `folders`: the project's real folders by template path with their ISO 19650 state, own or inherited
  (`setupFolderStates` in `@sitekeep/shared`); after create each has its id.
- `apply` runs after the project, its parts and its people exist, outside the creating transaction; a throw is
  reported as `failed` and the project stays. The create answer lists `extensions: [{ id, module, status, notes }]`,
  the wizard's report shows them and the audit entry `project.created_from_template` records them.
- A value for a step no module that is on has is reported as `skipped`; a request without `extensions` (Community)
  is exactly the request it was before.
- `returnPath` (`/home?newProject=1`): a step that leaves the page (an external sign-in) comes back there; the
  projects list opens the wizard again and the draft brings back the step and its value.

SDK 0.23.0 also adds: `register(kind, handler, { retryable: true })` (an idempotent module job kind whose transient
failures, network or HTTP 429/502/503/504, the queue runs again after the backoff, like the core's own retryable kinds;
the failed-jobs view offers Retry for it), the `issueComments` table and `cdeStateOf(tree, folderId)` (a folder's own or
inherited ISO 19650 state). Connect 0.7.0 uses all of them.

**Imported reviews** (also 0.23.0, migration `0064_review_external`): `reviews.external` (`ReviewExternalInfo` in
`@sitekeep/shared`) holds a review brought from another system (Connect: ACC Reviews, issue #208): the source's number,
status, workflow name, people (a member matched by e-mail, else only the name), step history, files with their approval
and link to a SiteKeep version (or awaited), next actor and due date. Such a review is **read-only** (submit, cancel and
reassign answer `409`), is never anyone's task, gets no due-date reminders, notifications or delegation hooks, shows the
source's due date without driving reminders, and is visible to project administrators and the members it names. The
module writes the review, its instance (step names, no assignees) and `review_files` for the versions it finds.

### Job lanes (SDK 0.22.0)

The job queue has two lanes, each running one job at a time: **interactive** (short work a person is waiting for)
and **bulk** (the default: previews of large drawings, sheet and text extraction, conversions, exports). A kind
chooses its lane when it is registered: `deps.jobs.register(kind, handler, { lane: "interactive" })`. An interactive
job queued after a heap of bulk jobs starts at once in its own lane, and the bulk lane keeps moving while
interactive jobs come in; at most two jobs run together (sized for a 2 vCPU / 4 GB server). The lane follows the
kind, not a stored column, so jobs left from before a restart go back to their lane. Core interactive kinds:
`ifc_index`; Connect 0.6.0 declares `autodesk_sync` and `autodesk_file_import`. Keep a kind in the bulk lane when
it can run for minutes or needs much memory. An older core ignores the third argument (the kind stays in the single
queue), so a module may pass it without requiring `>=0.22.0`. SDK 0.22.0 exports the types `JobLane` and
`JobKindOptions`.

### Files on object storage (SDK 0.21.0)

The core's files may be on a bucket ([object storage](../onprem/object-storage.md): `CDE_STORAGE=s3` or `gcs`).
A module never builds paths itself: it reads with `storage.get(key, range?)` and, when a worker needs a file on disk,
`await storage.withLocalCopy(key, async (path) => …)` (or `acquireLocal(key)` + `release()`, `withLocalCopies` for
several). On the local disk that is the stored file itself (no copy); on a bucket a temporary copy that is removed
afterwards. `storage.localPath(key)` is deprecated: it throws `StorageNotLocalError` on object storage. SDK 0.21.0 exports
`withLocalCopies`, `StorageNotLocalError` and the types `LocalCopy`, `ByteRange`, `StorageEntry`; the `Storage` type
gains `get(key, range?)`, `exists`, `list`, `acquireLocal`, `withLocalCopy`, `info`, `ping`. A module that reads stored
files from disk needs `>=0.21.0` (Coordinate 0.6.0: clash detection, parameter changes).

### Assignee resolution: approval delegation (SDK 0.20.0)

The workflow engine asks the modules who acts for the people a step or a work is assigned to
([approval delegation](../features/DELEGATION.md), issue #190). A module registers a resolver while it loads:

```ts
registerAssigneeResolver({
  id: "platform.delegation",
  async delegates({ db, projectId, userIds, at }) { return [{ forUserId, userId, delegationId }]; },
});
```

The core calls it when a step becomes current or a work is assigned and stores the answer
(`workflow_instances.step_delegates`, `works.assignee_delegates`). A module running its own flow on the core's
instances (Field forms) calls `enterStepDelegates` when it moves a step, `stepActing` to decide who may answer (the
person or their delegate; the first answer for a person wins), records `onBehalfOfUserId` on the `workflow_actions`
row and sends `notifyDelegates` with its assignment notification. Also: `openDelegateSteps` (task lists),
`dropStepDelegation`, `delegateAccessGaps`, `actingAs` (engine). Delegation never widens folder permissions.

In the core's `LEGACY_URLS` table (`app/navigation/routes-table.ts`), a module's own pages are marked with
`module: "<id>"`; if the module is not installed, those addresses are not expected.

## Capabilities

An optional service that a module offers to another module or to the core. If the capability is missing,
the consumer hides the feature; the provider may not be installed.

| Capability | Provider | Consumer | If missing |
|---|---|---|---|
| `manage.workExists` (server) | Core Works engine (`works/capabilities.ts`) | Cost: linking a work item to a variation | Work link is rejected |
| `manage.workLabels` (server) | Core Works engine | Coordinate: label of the work item linked to a request | Label is empty |
| `connect.ui` (web) | Connect | File drawer: Edit and lock; Administration → Forma Sync | Hidden |
| `manage.ui` (web) | Manage | Work detail (package, meeting), registers, specification import, RFI draft, Drop and save | Hidden; Manage switches off |
| `ai.provider` (server) | AI | Every feature that needs a model (the core's `ai/provider.ts` gate) | `403 ai_off`; features fall back to the rule-based result |
| `ai.tasks` (server) | AI | Today: open "Today's Summary" task | No task |
| `ai.ui` (web) | AI | Ask panel, "Send to AI", Administration and project AI settings | Buttons and tabs hidden |
| `planning.schedules` (server) | Planning | Cost: schedule activities, data date, 4D links and planner permission in 5D; "Today" labels | Cost is not linked to activities, planner = project manager; no labels |
| `planning.progress` (server) | Planning | Field: approved quantities of progress forms (approve, revoke, approve again) | Forms are approved as before; no quantities reach a programme |
| `planning.fourD` (web) | Planning | The viewer's 4D panel (`?takvim=1`) | 4D button hidden |
| `coordinate.modelSets` (server) | Coordinate | Editing / deleting model sets | No check (no tests) |
| `coordinate.linkTargets` (server) | Coordinate | Issue ↔ clash group link | 404 |
| `coordinate.paramChanges` (server) | Coordinate | "Today" labels | No rows |
| `coordinate.clashTests` (web) | Coordinate | Coordination: Clash Tests tab | Tab hidden |
| `coordinate.viewerClash` (web) | Coordinate | The viewer's clash mode | `?clash=` is ignored |
| `coordinate.paramFile` (web) | Coordinate | File drawer parameter button / badge | Hidden |
| `connect.autodesk` (server) | Connect | Autodesk Viewer: ACC origin of a file and (Connect 0.12.0, not yet in the SDK type) the project's ACC connection and its server-side token (`projectConnections`, `connectionToken`); the per-person sign-in members stay for viewer 0.2.x | The viewer page asks for Connect |
| `autodeskViewer.file` (web) | Autodesk Viewer | File drawer: "Autodesk'te aç" for files whose copy is in ACC | Hidden |
| `autodeskViewer.tab` (web) | Autodesk Viewer | Model Görüntüleyici: the "Autodesk" tab next to "IFC (OpenBIM)" | No tabs: the IFC viewer alone |
| `field.forms` (server) | Field | "Today", hub labels, locations, two report datasets, Fotoğraflar (form photos), the issue page (linked forms) | Form rows and counts empty; no form photos, no linked forms |
| `field.externalForms` (server) | Field | Forma Sync: Autodesk forms | Forms are not synced |
| `field.newFormDialog` (web) | Field | Works "+ New" → Form | Option hidden |
| `cost` (web) | Cost | 4D panel (cost colour mode, cash flow, element cost), Schedule "Cost" dialog | Cost buttons and colour mode hidden |
| `cost.takeoff` (web) | Cost | PDF viewer "2D Take-off", saving a DWG measurement to the take-off | Button hidden, measurement only measures |
| `platform.reports` (server) | Platform | `GET /reports/catalog`: templates, example prompts, `aiAvailable` | Catalog without builder parts (empty templates, `aiAvailable: false`) |
| `platform.reports` (web) | Platform | "Raporlar" Dashboards tab, "Rapor" shortcuts open the builder, "Save as report" in Modele Sor | Fixed lists only; shortcuts open the module's lists; button hidden |
| `manage.templateApply` (server) | Manage | Project from a template (format v2): the template's `rfi`, `submittals`, `meetings` ([project templates](../features/PROJECT_TEMPLATES.md#module-hook)) | The part is skipped and reported (`module_not_installed`, or `unsupported` for a version without the handler) |
| `field.templateApply` (server) | Field | Project from a template (format v2): the template's `forms` | As above |
| Bridge kinds (`ServerModule.bridgeKinds`, `WebModule.bridgeKinds`; SDK 0.34.0) | Platform (`platform.dashboard`), Field (`field.forms`) | "Köprüler": what may be shared, the lists, the target's read-only view | The kind is not offered; its bridges are not listed in the target and answer 404 (they come back with the module) |

New capability: add the type to `sdk/capabilities.ts`, the providing module registers it, and the consumer requests it with `capability(...)`
/ `webCapability(...)`.

## Adding to the SDK and releasing

If a module needs something new from the core, add an explicit export to `apps/*/src/sdk/index.ts`
(with a comment saying which section it belongs to), then `npm run build -w @sitekeephq/sitekeep-sdk` regenerates
the shims (`sdk-shim.test.ts` catches it if you forget).

The SDK uses semver: an addition is a minor version; removing an export or changing a signature is a major version. Throughout 0.x, modules write `>=<version they use> <1.0.0` in `peerDependencies` (npm treats `^0.1.0` as incompatible with `0.2.0`).
Release: `packages/sdk/package.json` version → PR → merge → `git tag -a sdk-vX.Y.Z -m "SDK X.Y.Z" && git push origin sdk-vX.Y.Z`
(`.github/workflows/sdk-release.yml`; `prepack` generates the type declarations). The module repository takes the new SDK
into `devDependencies` and updates the `peerDependencies` range if needed.

### Outbound connections

A module that connects to another server declares the connection when it loads, at the top level of its
server entry (so it is attributed to the module), and passes its id on every call:

```ts
import { msg, outboundFetch, registerPrivacyConnection } from "@sitekeephq/sitekeep-sdk/server";

registerPrivacyConnection({
  id: "autodesk",                                   // the `connection` of its calls
  name: msg("integrations:privacy.autodesk"),       // a text key of the module (or plain text)
  description: msg("integrations:privacy.autodeskSends"),
  hosts: ["developer.api.autodesk.com"],            // shown in the list; hosts the log sees are added
  defaultEnabled: true,                             // false: off until an administrator turns it on
});

await outboundFetch("entegrasyon:autodesk", url, init, { connection: "autodesk" });
```

The Privacy Centre lists it (while the module is on) with its servers, last use and an on/off switch
([privacy](../features/PRIVACY.md#external-connections-list)). The SDK's `outboundFetch` / `outboundCall`
throw `UndeclaredConnectionError` before connecting when the `connection` is missing or not declared;
the core's connections (`ai:<providerId>`, `ai:env`, `smtp`, `office:*`, `google`) need no declaration.
Since SDK 0.15.0.

### Third-party notices of a module

The core's `THIRD_PARTY_NOTICES.md` covers what SiteKeep Community ships and leaves the Enterprise modules out. A module that has
runtime `dependencies` of its own (beyond its `peerDependencies`, which the core provides) carries its own
`THIRD_PARTY_NOTICES.md`, generated by the core's tool from the module's `package-lock.json` and `node_modules`. It lists the
packages the module's dependencies reach that the core does not already ship (same name@version), with their licence texts.
Today only `sitekeep-ai` has such dependencies (`@cursor/sdk` and what it needs); the other modules have none and carry no file.

With the core checked out next to the module (`../sitekeep`, or set `SITEKEEP_CORE`) and `npm ci` run in the module:

```sh
npm run notices          # in the module: writes THIRD_PARTY_NOTICES.md
npm run notices:check    # in the module: exit 1 when it is out of date or a licence is not allowed
# the same from the core:
node tools/third-party-notices.mjs --module ../sitekeep-ai [--out ../sitekeep-ai/THIRD_PARTY_NOTICES.md] [--check]
```

- Licences: the core's allow-list applies. A proprietary package a module may ship is named in `MODULE_ACCEPTED`
  (`tools/third-party-notices.mjs`) with the note shown in the file (today `@cursor/sdk`, AI module only; it stays in
  `FORBIDDEN_PACKAGES` for the core).
- The file is in the package's `files` in `package.json`, so it is published with the module.
- Before tagging a module release: run `npm run notices:check` in the module (module CI has no core checkout, so it does
  not run there). When a dependency is added or upgraded, or the core starts or stops shipping one of the module's
  packages, regenerate the file and commit it with the change.
- Adding the first runtime dependency to a module: add the two scripts below to its `package.json`, add
  `THIRD_PARTY_NOTICES.md` to `files`, and generate the file.

```json
"notices": "node ${SITEKEEP_CORE:-../sitekeep}/tools/third-party-notices.mjs --module .",
"notices:check": "node ${SITEKEEP_CORE:-../sitekeep}/tools/third-party-notices.mjs --module . --check"
```

## Upgrading a module version

1. In the module repository: PR → merge → version → `vX.Y.Z` tag (CI publishes). A module with its own `THIRD_PARTY_NOTICES.md`: `npm run notices:check` first ([above](#third-party-notices-of-a-module)).
2. Here: `npm install @sitekeephq/sitekeep-ee-<id>@X.Y.Z --save-exact -w @sitekeep/server -w @sitekeep/web`, the version row in this document → PR → green CI → merge.
   Check `package-lock.json` afterwards: the module must stay at `node_modules/@sitekeephq/sitekeep-ee-<id>`. When the
   module's SDK range was raised, npm can mistake the workspace SDK link for a conflict and nest the module under
   `apps/server/node_modules` and `apps/web/node_modules` instead; the Community image removes modules only from the
   root `node_modules`, so a nested copy would ship closed code. Move the entry back to the root (one entry, same
   `resolved` / `integrity`) and confirm with `npm ci` (seen with Connect 0.5.0 / 0.5.1, 18.11.2026).
3. Production: deploy (the `.npm_token` on the server must have read access).

## GitHub Packages access

The packages are private. A repository's CI (`GITHUB_TOKEN`) can read a package published from another repository only if the package's
settings allow it: package page → **Package settings → Manage Actions access → Add
repository** (Read).

| Package | Repositories that need to read it |
|---|---|
| `bim-viewer` | `7d-cde` and module repositories that use the viewer types (`sitekeep-coordinate`, `sitekeep-planning` …) |
| `sitekeep-sdk` | `sitekeep-cost`, `sitekeep-field`, `sitekeep-coordinate`, `sitekeep-planning`, `sitekeep-ai`, `sitekeep-manage`, `sitekeep-connect`, `sitekeep-platform`, `sitekeep-autodesk-viewer` (and later module repositories) |
| `sitekeep-ee-cost` | `7d-cde` |
| `sitekeep-ee-field` | `7d-cde` |
| `sitekeep-ee-coordinate` | `7d-cde` |
| `sitekeep-ee-planning` | `7d-cde` |
| `sitekeep-ee-ai` | `7d-cde` |
| `sitekeep-ee-manage` | `7d-cde` |
| `sitekeep-ee-connect` | `7d-cde` |
| `sitekeep-ee-platform` | `7d-cde` |
| `sitekeep-ee-autodesk-viewer` | `7d-cde` |

Developer machines and the production server use a personal token with `read:packages` (`NODE_AUTH_TOKEN`, `.npmrc`).

## Extracting a new module (checklist)

1. List what the module takes from the core; find the places where the core connects to it directly (routes, reminders, tasks, reports, menus, buttons on other pages).
2. Add what is needed to the SDK; turn the links from the core to the module into contract fields or capabilities.
3. Move the code to `packages/ee-<id>` (`server/`, `web/`), take its schema and migrations (idempotent), add it to `KNOWN_MODULES` (server, web, vitest); access the core only through `@sitekeephq/sitekeep-sdk/*`.
4. Move its tests to `apps/*/test/modules/<id>`; in mixed tests, make the module steps depend on the module being installed.
5. `npm test` and `SITEKEEP_MODULES="" npm test`, e2e, Dockerfile.
6. Create the `sitekeep-<id>` repository using `sitekeep-cost` as the model, publish the package, delete `packages/ee-<id>` here and add the pinned version; grant package access; update this document and the module page.
