# Field module

SiteKeep Field: form templates (including templates from PDF), forms, approval workflow and form PDFs.
Product description: SiteKeep editions and modules §2.
Feature document: [Form PDF](../features/FORM_PDF.md).

| | |
|---|---|
| Repository | [sitekeephq/sitekeep-field](https://github.com/sitekeephq/sitekeep-field) (private); local clone `~/Desktop/7dimensions/sitekeep-field` |
| Package | `@sitekeephq/sitekeep-ee-field` (GitHub Packages) |
| Version in this repository | `0.5.0` (`apps/server/package.json`, `apps/web/package.json`) |
| SDK used | `@sitekeephq/sitekeep-sdk` `>=0.16.0 <1.0.0` |
| ID | `field` (`SITEKEEP_MODULES`) |

Unlike Cost, the three steps were done in one go (the infrastructure was ready). The history before the move is in this
repository (`apps/server/src/modules/forms`, `apps/web/src/features/forms`).

## Boundary

Locations (location tree, location links) stay in the core: issues and files are also linked to locations.
A form's location is a `location_links` record in the core (`kind = "form"`).

The AI features (form template draft, workflow draft, PDF field naming) call Field's
routes over HTTP; the API contracts they share stay in the core:
`apps/server/src/contracts/forms.ts` (template, workflow and naming schemas; Field takes them from the SDK).

## What is in the package

| Location (in the repository) | Contents |
|---|---|
| `server/index.ts` | Module: migrations, routes, My Tasks source, `tables` for developer tools; registers the capabilities and the "forms" report dataset when loaded |
| `server/routes/`, `service.ts`, `flow.ts`, `library.ts` | Templates, forms, attachments, issues, workflow, template library |
| `server/pdf*.ts` | PDF field detection, writing to PDF, page layout (worker), PDF export |
| `server/capabilities.ts` | `field.forms`, `field.externalForms` |
| `server/schema-tables.ts` | `form_templates`, `form_pdf_sources`, `form_template_versions`, `forms`, `form_attachments`, `form_issue_links` |
| `web/` | Forms page, form filling, PDF template page, "+ New" form dialog, offline drafts |
| `migrations/0000_forms` | Own journal `drizzle.__drizzle_migrations_field`; idempotent, from the core's 0012, 0020, 0021 |

Still in the core: the web API client's form calls (`api.formTemplates`, `api.forms` …),
shared types (`packages/shared`), the contracts above. Strings are in the module (`locales/`).

## Where it connects to the core

| Core | How |
|---|---|
| Routes, My Tasks (form steps) | `ServerModule.routes`, `taskSources` |
| "Today": my draft forms; hub labels | `field.forms` (`drafts`, `list`, `link`) |
| Locations: linking a location to a form, labels | `field.forms` (`list`) |
| Reports: `forms` dataset | registered while the module loads |
| Reports: form label in workflow steps, form counts by location | `field.forms` (`list`) |
| Autodesk forms (Forma Sync) | `field.externalForms` (`upsert`); without Field, forms are skipped |
| Fotoğraflar: form photos, their tags | `field.forms` (`photos`, `photo`; SDK 0.26.0) |
| Issue page: "Bağlı Formlar" (the form item an issue was opened from) | `field.forms` (`issueForms`; SDK 0.26.0) |
| Gizlilik Merkezi: the `weather` connection (off by default) | `registerPrivacyConnection`, `outboundFetch` |
| Developer tools (demo data, reset, date shifting, scripts) | `ServerModule.tables` → `moduleTable("field", …)` |
| Menu, pages, the "Forms" view in Works, legacy addresses | `WebModule.projectNav`, `projectRoutes`; `HubView.webModule`, `LEGACY_URLS.module` |
| "+ New" → Form | `field.newFormDialog` |
| PDF fonts | SDK `pdfFontBytes()` |
| Project templates: the template's `forms` | `field.templateApply` ([below](#project-templates)) |

## Project templates

A project template (format v2, [project templates](../features/PROJECT_TEMPLATES.md#module-hook)) may carry
form templates. The core hands them to Field through the `field.templateApply` capability after the
project is created; without Field, or with a version without the handler, they are skipped and reported.

Applied (branch `feat/template-apply` of `sitekeep-field`, `server/template-apply.ts`): each entry of
`forms` becomes a form template with the entry's `key` as code, its name and category, one section per
template section with a multi-line text item, the party filling the section (`editor`, a slot) as the
item's help ("Filled by: Contractor"), and the template's workflow (`workflow`, by name) as the approval
flow. A code the project already uses is skipped and reported.

Not applied yet: enforcing the section editor (only that party may fill the section). Needed: an
editor per section in `FormTemplateSchema` and a check in the fill and submit routes.

Release: the handler needs SDK 0.13.0 (`TemplateApplyContext`). Publish the SDK, raise the module's SDK
`devDependencies` / `peerDependencies`, release the module and pin it here.
`apps/server/test/modules/field/template-apply.test.ts` runs once the installed version has the handler.

## Assigned and recurring forms (Field 0.8.0)

A form has an assignee (**Sorumlu**) and a due date (**Termin**). The assignee may fill the draft; only a project
administrator or the author assigns, re-assigns or deletes it (audit `form.assigned`, in-app and e-mail notification
`form.assigned`, `form.due_soon`, `form.overdue`; see [WORKFLOW_EMAIL](../features/WORKFLOW_EMAIL.md)). The assignee
must be a member of the project. Bugün lists the user's draft forms (made by them and not assigned to somebody else,
or assigned to them) with the due date, through `field.forms` `drafts` (`FormSummary.dueDate`, SDK 0.24.0).

A template can have a **repeat schedule** (every day, every weekday, weekly on a weekday, monthly on a day 1-28; assignee;
due after N days; start date), set by a project administrator (audit `form.template_schedule`). The module's
`reminders` hook (the daily and periodic reminder run) makes one draft form per template and day, unique in the
database (`forms_scheduled`), assigned to the schedule's person, and sends the due reminders.

The forms list has search, the Sorumlu and Sıradaki taraf (whose turn: the assignee or author of a draft, the current step's
parties of a review) columns and filters, a column chooser, bulk edit of assignee / due date for drafts, and an Excel
export (`GET /projects/:pid/forms-export`, same filters).

## Daily reports: weather, labour by company, issues, photos, offline (Field 0.10.0)

**Weather.** A template item can be filled from the day's weather at the site (`autoFill`: `weather.condition` on a
choice or text item, `weather.tempMin`, `weather.tempMax`, `weather.precipitation`, `weather.wind` on number items;
kept on the stored schema like the conditions, `shared/weather.ts`). The built-in "Günlük Şantiye Raporu" has them. A
project administrator sets the provider (Kapalı / Open-Meteo, free, no key) and the site coordinates under Formlar →
Şablonlar → Hava durumu (place search; the project's set-up location is offered as the search text; audit
`form.weather_settings`). When a form is made, empty weather items are filled; "Hava durumunu getir" on a draft fills
them again. A day is asked once per project and kept (`form_weather_days`; today and later days again after three
hours). Every call goes through the connection `weather` (hosts `api.open-meteo.com`, `archive-api.open-meteo.com`,
`geocoding-api.open-meteo.com`), **off by default**: nothing is sent until a system administrator turns it on in the
Privacy Centre; the kill switch stops it, the outbound log shows each call (purpose `hava_durumu`). Only coordinates
and the date are sent. Migration `0002_form_weather` (module journal).

**Labour by company.** Table columns of type `company` (SDK 0.26.0) take a company of the project (its id); the
server refuses other companies, the PDF prints the name. The daily report's Personel table uses it for Firma.

**Form ↔ issue.** Any item of a saved form can open an issue ("Sorun aç", not only failed answers); the form shows the
issue on the item, the issue page lists the form item under "Bağlı Formlar".

**Photos.** Photo answers of forms are in Fotoğraflar (source "Form fotoğrafı") with the record's location; every
project member sees them (forms are visible to the project); tags: project administrators, the form's author or
assignee.

**Offline.** A new form made without a connection is a draft on the device (with its assignee and due date) and is
sent when the connection returns; each step (create, photo, save, submit) carries an Idempotency-Key, so a resend
never makes a second form. "+ Yeni → Form" offers the templates kept on the device when offline.

## Tests

| Location | What |
|---|---|
| `sitekeep-field`: `npm test` | Boundary check, PDF field ID unit test (test copies instead of the SDK) |
| `apps/server/test/modules/field/` | Forms API, PDF templates, field detection, writing to PDF, workflow, project template forms (`template-apply.test.ts`, skipped while the installed version has no handler); weather, company columns, issue links both ways, form photos and offline creation (`forms-p2.test.ts`) |
| Cross-cutting tests (AI, MCP, reports, hub, developer tools) | Form steps with `hasField` (`test/helpers/modules.ts`) |
| `e2e/specs/` | form scenarios |

## What stays in the core

No open work (10.11.2026). The following stay in the core on purpose or are shared with other modules:

- The form API client is in the package (`web/api.ts`, `formsApi`); the core's `api.ts` keeps only `formTemplates` for Works "+ New → Form". Form AI features are not listed and not queued while Field is not installed (AI module, `product`). Form helpers used only by Field (value validation, scoring, form number, template similarity, workflow rows) are in the package (`shared/forms.ts`, `shared/form-pdf.ts`); the form template and form DTOs are in the core because the core's form PDF, reports and AI parts also use them. Strings are in the module (`locales/`).

## Approval delegation

From module 0.7.0 (SDK 0.20.0), issue #190: form approval steps go to the delegates of their people as well
(`enterStepDelegates`, `stepActing`, `notifyDelegates`); a delegate's answer is recorded with
`on_behalf_of_user_id` and printed as "B (A adına, vekâleten)" in the form PDF (stamps; the generic layout lists the
approval history). The delegations themselves are the Platform module's: [approval delegation](../features/DELEGATION.md).
