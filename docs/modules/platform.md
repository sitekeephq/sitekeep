# Platform module

SiteKeep Platform: **report dashboards**. Decided in issue #82 §2: the report builder (dashboards, templates,
AI) is Enterprise; Community keeps fixed lists per area with CSV export. Product description:
SiteKeep editions and modules.

| | |
|---|---|
| Repository | [sitekeephq/sitekeep-platform](https://github.com/sitekeephq/sitekeep-platform) (private); local clone `~/Desktop/7dimensions/sitekeep-platform` |
| Package | `@sitekeephq/sitekeep-ee-platform` (GitHub Packages) |
| Version in this repository | `0.9.0` (`apps/server/package.json`, `apps/web/package.json`) |
| SDK used | `@sitekeephq/sitekeep-sdk` `>=0.37.0 <1.0.0` |
| ID | `platform` (`SITEKEEP_MODULES`, licence `modules`) |

## What moved and what stayed

| Moved to the module | Stayed in the core (Community) |
|---|---|
| Saved dashboards: `GET/POST /projects/:pid/reports`, `GET/PATCH/DELETE /reports/:id`, sharing (private / company / project admins / project), owner-or-admin editing | The **dataset registry** (`reports/datasets.ts`, `datasets-works.ts`, `datasets-modules.ts`, `model/report-dataset.ts`): the core's datasets and those other modules register (`reportDatasets.register`, SDK) |
| Version history: `/reports/:id/versions`, `/versions/:v`, `/restore` | The **query engine** (`engine.ts`, `run.ts`, `spec.ts`): filters, grouping, buckets, metrics, with the caller's permissions |
| Dashboard data and live refresh: `/reports/:id/data`, `/reports/:id/stamp` | **Change stamps** (`stamp.ts`, table `report_change_stamps`, the triggers of migration 0020) and `GET /reports/stamp?datasets=` |
| AI builder `POST /reports/generate`: dataset router, prompt (`router.ts`, `prompt.ts`), draft validation (`parseDraft`), the direct model (`llm.ts`, `AI_BASE_URL` / `AI_MODEL`) | `GET /reports/catalog` (datasets, module families; the module adds templates, example prompts and `aiAvailable` through `platform.reports`) and `POST /reports/query` (ad-hoc queries, MCP `cde_report_run`) |
| "Yapay zekâ ile onar" `POST /reports/:id/repair` (`repair.ts`) | **Fixed lists**: "Raporlar" shows one list per dataset, grouped by area, and `GET /reports/datasets/:name/csv` |
| Built-in templates (`templates.ts`, `templates-modules.ts`, `template-text.ts`) and example prompts | `reportDraftSchema` (SDK; the AI module validates task answers against it) and `extractJson` (now `ai/json.ts`) |
| The sandboxed dashboard frame and its `CDE.*` chart library (`report-frame.ts`, formerly in `packages/shared`), PDF snapshot (print) | Dataset permissions (each dataset's own visibility rule) |
| Web: Dashboards tab, `reports/:rid` (view, edit, HTML editor, versions, repair), "Save as report" in Modele Sor | The project switch `reports` (Proje Ayarları → Modüller) |
| Tables `dashboards`, `dashboard_versions` | `report_change_stamps` |
| Scheduled report e-mails (`server/schedules/`, tables `report_schedules`, `report_schedule_runs`, `report_schedule_opt_outs`) | The job queue, the reminder round, SMTP and the outbound registry they run on |
| Texts: `reports` keys of templates, examples, builder errors (server) and the builder screens and frame texts (web) | `reports` keys of datasets, values, validation, lists |

No scheduled reports existed before the split. Scheduled e-mails were added in the module afterwards (0.6.0: a link,
fixed times; 0.7.0: rule with time zone, roles, a PDF per recipient with their permissions, retries, opt-out), see
[below](#scheduled-report-e-mails).

## Data: the tables stay where they are

Live installations have dashboards. Nothing is copied or renamed:

- The core created `dashboards` and `dashboard_versions` in `0005_reports` and still does on a new install (its migrations are history).
- The core's `0046_reports_to_platform` is the drizzle-kit output with the two generated `DROP TABLE` statements removed (as `0042`): it changes nothing and only moves the snapshot past the tables, so a later generated migration does not drop them. The core never creates, alters or drops them again.
- The module's `migrations/0000_dashboards.sql` (journal `drizzle.__drizzle_migrations_platform`) adopts them: `CREATE TABLE IF NOT EXISTS`, constraints in `DO … EXCEPTION WHEN duplicate_object`, `CREATE INDEX IF NOT EXISTS`. On an old database it changes nothing.
- Without the module the tables and rows stay untouched (no route reads them); installing the module later brings them back as they were.
- `apps/server/test/reports/platform-upgrade.test.ts` checks both: a database migrated up to `0045` with dashboards and versions, then upgraded without the module (rows unchanged) and with it (rows unchanged, dashboards list, open, run and save a new version).
- The SDK still exports `dashboards` (deprecated, `sdk/legacy-tables.ts`, outside drizzle-kit's schema glob) for modules built against older SDKs (the AI module's evaluation fixture).

## Where it connects to the core

| Core | How |
|---|---|
| Routes | `ServerModule.routes` (`/projects/:pid/reports…` except `catalog`, `query`, `stamp`, `datasets/:name/csv`) |
| Catalog | server capability `platform.reports` (`catalog(deps, access, lang)` → templates, example prompts, `aiAvailable`) |
| Datasets, queries, stamps | SDK: `reportDatasets`, `enabledDatasets`, `createReportContext`, `runQueries`, `queryProblems`, `readStamp`, `querySpecSchema` … |
| Direct model | `AppDeps.reportLlm` (tests' fake); unset, the module fills it from `AI_BASE_URL` / `AI_MODEL`, and Gizlilik Merkezi lists it |
| Web | capability `platform.reports` (`Dashboards`, `createDashboard`), `projectRoutes: reports/:rid` |
| MCP | `cde_reports_list` and `cde_report_save` need the module (`TOOL_MODULES`); `cde_report_datasets` and `cde_report_run` with `queries` are core |
| Bridges | `bridgeKinds: [platform.dashboard]` (SDK 0.34.0): a dashboard shared read-only into another project; routes `/projects/:pid/bridges/:bid/dashboard…` open the bridge with `openBridge` and run the queries as the bridge's maker; web `bridgeKinds` → `BridgedDashboard` ([bridges](../features/PROJECT_BRIDGES.md#dashboards)) |

Without the module: "Raporlar" shows the lists only; the "Rapor" buttons on module pages open the module's lists
(`reports?view=lists&module=…`); builder links (`?new=ai`, `?template=`) land on the lists; `reports/<id>` is not a route;
"Save as report" in Modele Sor is hidden; `/reports` (dashboards) answers 404.

## Widget dashboards

From module **0.8.0**: a dashboard can be a widget layout built in a visual editor without AI (KPI, bar, line, pie,
donut, table, text; columns, grouping with date buckets, metrics, filters by field type, sort, limit; live preview).
The layout (`shared/layout.ts`, zod, `version: 1`) is stored in a nullable `layout jsonb` on `dashboards` and
`dashboard_versions` (migration `0005_dashboard_layout`) and compiled on save into the html + queries everything else
reads, so the frame, live refresh, bridges, export, PDF and MCP are unchanged; `NULL` stays custom HTML. Core change:
`zod` declared in `apps/web` (the module's peer, already in the lockfile). Details and limits:
[REPORTS.md §10](../features/REPORTS.md#10-widget-dashboards-and-the-visual-editor-enterprise-platform-080).

## Scheduled report e-mails

Issue #207. Module 0.6.0 added a link-only e-mail at fixed times; **0.7.0** made it what the quotation promises. Details,
API and limits: [REPORTS.md §9](../features/REPORTS.md#9-scheduled-e-mails-enterprise-platform-070).

| | |
|---|---|
| Scheduler | The core's reminder round (module `reminders`, every 15 minutes) claims due schedules (`next_run_at`) and queues a job |
| Runner | Job kinds `platform_report_schedule` (bulk) and `platform_report_schedule_test` (interactive), registered on `deps.jobs` in `routes`; retries are re-queued with `runAfter` (at most 3 attempts) |
| Permissions | Per recipient: `projectAccess` for the recipient's user, `createReportContext` + `runQueries` with it; skips people who left, are deactivated, cannot open the dashboard or opted out |
| PDF and mail | `pdf-lib` (optional peer, as Field) with the SDK's `pdfFonts`; the core's mailer (`deps.mailer`) through `outboundCall` (connection `smtp`), with the PDF attached |
| Audit | `report.schedule_*`; `report.schedule_sent` per attempt (recipients and outcomes, no content) |
| Migrations | `0003_report_schedules` (0.6.0), `0004_report_schedule_runs` (0.7.0: columns on `report_schedules`, tables `report_schedule_runs`, `report_schedule_opt_outs`); idempotent like `0000` |
| SDK | `>=0.24.0` from 0.7.0 (`jobs.enqueue(…, { runAfter })`); nothing new in the core |

Without the module the tables stay untouched and nothing is sent.

## Approval delegation (vekâlet)

From module 0.4.0 (SDK 0.20.0), issue #190: the delegations (table `delegations`, migration `0001_delegations`), the
`/delegations` API, start / end notifications (the reminder round), the "Vekâletler" project page and the assignee
resolver the core's workflow engine asks. MCP: `cde_delegations_list`, `cde_delegation_create`,
`cde_delegation_end` (`TOOL_MODULES`). Details: [approval delegation](../features/DELEGATION.md).

## Follow-ups in other repositories

- **AI module**: the `report_generate` / `report_repair` features call the module's routes; give them `product: "platform"` (as `form_flow` has `"field"`) so they are hidden without it. Move the evaluation fixture off the deprecated `dashboards` export.

## Tests

| Where | What |
|---|---|
| `sitekeep-platform/test` | boundary, locales, router, draft ids, repair, frame (CSP, nonce, runtime, warnings), widget layout (schema, compile, editor helpers, templates) |
| `apps/server/test/modules/platform` | dashboards API, sharing, versions, AI builder with a fake model, repair, templates on seeded module data, MCP by name; a dashboard through a bridge (`bridge-dashboard.test.ts`); scheduled e-mails (`report-schedules.test.ts`, module ≥ 0.7.0); widget dashboards (`layout-dashboards.test.ts`, module ≥ 0.8.0) |
| `apps/server/test/reports` | Community: engine, datasets, permissions, catalog without builder parts, CSV, stamps, the upgrade path |
| `e2e` | `reports.spec.ts` builder journeys `needsModules("platform")` (blank dashboard, a widget table with an added column); `reports-lists.spec.ts` (Community lists and CSV) |
