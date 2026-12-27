# Planning module

SiteKeep Planning: Schedule (iş programı; Primavera P6 XER, MS Project XML, Excel / CSV import, versions,
comparison, Gantt, S-curve) and 4D (link rules, activity links, 4D status, the viewer's
4D panel). Product description: SiteKeep editions and modules §2.
Feature documents: [4D / 5D](../features/4D_5D.md), [time–distance and programme authoring](../features/TIME_DISTANCE.md).

| | |
|---|---|
| Repository | [sitekeephq/sitekeep-planning](https://github.com/sitekeephq/sitekeep-planning) (private); local clone `~/Desktop/7dimensions/sitekeep-planning` |
| Package | `@sitekeephq/sitekeep-ee-planning` (GitHub Packages) |
| Version in this repository | `0.9.0` (`apps/server/package.json`, `apps/web/package.json`) |
| SDK used | `@sitekeephq/sitekeep-sdk` `>=0.37.0 <1.0.0` |
| ID | `planning` (`SITEKEEP_MODULES`) |

The history before the move is in this repository (`apps/server/src/{schedule,sim}`,
`apps/web/src/features/{schedule,sim}`).

## Boundary

5D cost is in Cost ([cost.md](cost.md)); Cost accesses schedules through the `planning.schedules` capability.
SDK 0.4.0 removed the old temporary exports (`loadActivities`, `scheduleFor`, `refDate`, `canPlan`,
`elementActivities`, `scheduleApi` …); this is why it ships together with Cost `0.2.0`.

Shared parts moved into the core:

| Core | What |
|---|---|
| `apps/server/src/core/formats/{xml,zip,text,dates}.ts` | XML reader (also used by BCF), ZIP, text decoding, date helpers |
| `apps/server/src/i18n` `Translate`, `defaultTranslate` | Language of the parsers' warnings |
| `apps/server/src/model/versions.ts` | Visible IFC versions, detailed index (shared by 4D and 5D) |
| `apps/server/src/model/rule-match.ts`, web `shared/ui/RuleMatchEditor.tsx` | Rule engine and its editor (shared with Cost) |
| `apps/web/src/sim.css` | 4D / 5D panel styles (loaded by `main.tsx`) |

## What is in the package

| Location (in the repository) | Contents |
|---|---|
| `server/index.ts` | Module: migrations, routes, `tables`; registers the `planning.schedules` and `planning.progress` capabilities and the `schedule_activities` dataset when loaded |
| `server/schedule/progress*.ts`, `shared/progress.ts` | Progress entries (approved quantities): rollup into the activities, progress table import with a saved column mapping, time–distance actuals ([details](../features/TIME_DISTANCE.md#progress-entries)) |
| `server/schedule/xer-progress.ts` (0.8.1) | Progress import from another provider's P6 XER: quantity from resource actuals or % × planned quantity, data date / actual finish, chainage UDFs or the activity range; a newer XER of the same provider replaces its earlier ones ([details](../features/TIME_DISTANCE.md#import-from-a-p6-xer-another-providers-programme)) |
| `server/schedule/` | Import (XER, MSPDI, Excel / CSV and formulas), schedules, activities, version comparison, routes |
| `server/routes.ts`, `service.ts`, `fourd.ts`, `suggest.ts` | 4D: link rules, suggestions, 4D status |
| `server/schema-tables.ts` | `schedules`, `schedule_activities`, `schedule_dependencies`, `activity_links`, `schedule_link_rules` |
| `web/` | Schedule page (Gantt, activity drawer, import), 4D panel, link rules dialog, API client |
| `migrations/0000_planning` | Own journal `drizzle.__drizzle_migrations_planning`; idempotent, from the core's earlier migrations |
| `migrations/0003_progress` (0.8.0) | `schedule_progress_entries`, `schedule_progress_imports`, `schedule_progress_mappings`; `schedule_activities.actual_quantity`, `progress_prior` |
| `migrations/0004_progress_xer` (0.8.1) | `schedule_progress_entries.start_date`; `schedule_progress_imports.kind`, `provider`, `data_date` |

## Where it connects to the core

| Core | How |
|---|---|
| Routes | `ServerModule.routes` |
| "Today": schedule labels | `planning.schedules.labels` |
| Cost: 5D activities, cash flow, planner permission | `planning.schedules` |
| Field: approved quantities of progress forms | `planning.progress` (SDK 0.34.0 type; Planning 0.8.0) |
| Reports: `schedule_activities` | registered while the module loads |
| Viewer: 4D panel (`?takvim=1`) | `planning.fourD`; otherwise the 4D button is hidden |
| Menu, page, Model tab, legacy addresses | `projectNav` (at the top of the Planning group), `projectRoutes`; `MODEL_TABS.webModule`, `LEGACY_URLS.module` |
| Developer tools (demo schedule, reset, date shifting) | `moduleTable("planning", …)` |

The project module switch (`schedule`, project settings) did not change: while Planning is installed, Schedule can be
turned off in a project.

## Tests

| Location | What |
|---|---|
| `sitekeep-planning`: `npm test` | Boundary check, unit tests of the pure helpers (formulas, CPM, progress rollup, XER progress rows …) |
| `apps/server/test/modules/planning/` | Import and schedule API, 4D engine, 4D + 5D HTTP scenario (5D steps if Cost is installed); `progress-api.test.ts`: rollup, import mapping and dedup, exports, and form approve / revoke / approve again (Field steps when Field 0.12.0 is installed); `progress-xer-api.test.ts`: P6 XER progress (quantity sources, same file, a newer XER of the provider replaces the earlier one, an older one refused) |
| `e2e/specs/` | schedule and 4D scenarios |

## What stays in the core

No open work (10.11.2026). The following stay in the core on purpose or are shared with other modules:

- Schedule DTOs, activity status labels and 4D link rules are in the package (`shared/schedule.ts`, `shared/sim.ts`); activity dates, date helpers, rule matching and cash flow types, also used by the core, are in the core. Strings are in the module (`locales/`); the `schedule` / `sim` keys also used by Cost are in the core.
