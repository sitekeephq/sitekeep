# Folder naming mode and automatic review rules

Issue #213 (Forma parity for DIKIMEVI-NATOYOLU). Core, Community.

## 1. Folder naming mode: "no naming standard"

Each folder has a naming mode (`folders.naming_mode`, migration `0067_naming_mode_auto_reviews`):

| Mode | Meaning |
|---|---|
| `inherit` (default) | The nearest ancestor's standard applies; without one, the project's container (document code) standard. |
| `standard` | The folder's own standard (`namingStandardId`) applies here and in the subfolders that inherit. |
| `none` | No standard here nor in the subfolders that inherit, **and no container standard fallback**. A subfolder can set its own standard again. |

In Forma a naming standard is assigned per folder and does not flow down to subfolders that have none; `none`
reproduces that for the folders where Forma has no standard. Existing folders keep their behaviour: the migration
sets `standard` where a folder sets a standard itself and `inherit` everywhere else.

Every naming check goes through `FolderTree.namingSource()` (`namingStandardId()`, `effectiveNamingStandardId()`),
so the mode applies everywhere: upload and new-version validation, `POST /naming/validate`, rename and move, copy,
CDE transitions, document codes and their backfill (`document-code.ts`, where the container fallback is skipped
below `none`), review chains (naming fields), close-out archive, OpenCDE Documents API, sheets and docintel.

- **API:** `PATCH /projects/:pid/folders/:fid` takes `namingMode` (`inherit | none | standard`) next to
  `namingStandardId`; the same permission as before (manage on the folder). `none` and `inherit` clear the folder's
  own standard; `standard` needs one. A client that sends only `namingStandardId` keeps the old meaning (an id =
  `standard`, `null` = `inherit`; a `none` folder stays `none`). `FolderDto.namingMode` is returned.
- **Audit:** `folder.naming_changed` with `{ from: { mode, standardId }, to: { mode, standardId } }`.
- **UI:** Folder Settings → Naming Standard: "Inherit from Parent Folder", "No Naming Standard", or a standard.
- **MCP:** `cde_folder_update` takes `namingMode`; `cde_folder_tree` shows it.
- **Templates and export:** project templates carry `noNaming: true` on a folder (and on not-yet-created folders);
  the project export (`folders.json`) carries `namingMode` (older exports: derived from the standard id).
- **Forma Sync:** Connect does not create SiteKeep folders from Forma today (folders are mapped to existing ones),
  so there is nothing to set yet. When Connect creates folders from Forma, it writes `none` for a Forma folder
  without a naming standard.

## 2. Automatic review rules ("Review auto-triggers")

A rule (project-scoped, `auto_review_rules` + `auto_review_rule_folders`) starts a review with a review template when
a file version arrives in one of its folders:

- **Folders:** one or many, optionally with their subfolders. The bulk helper adds every folder whose path from the
  project root matches a pattern (`*` inside a name, `**` for any folders, case-insensitive), e.g.
  `**/01-Paylaşılan (Shared for Review)/**/ARC` for one discipline's ~38 "Shared for Review" folders.
- **Events:** `upload` (a new file), `version` (a new version of a file in the folder), `copy` (copied into the
  folder), `move` (moved into the folder, including an administrator's CDE override). Forma's rules use upload and copy.
- **Template** (a review template of the project) and **title pattern** with `{discipline}`, `{file}`, `{folder}`,
  `{date}`, `{count}`, `{rule}` and any naming field or attribute of the first file (`{Disiplin}`). `{discipline}`
  is the file's `Discipline` / `Disiplin` (or `Rol`) field. Empty placeholders drop out ("Onay - Otomatik"). An
  empty title leaves the template's review number, else the rule name.
- **Initiator:** `uploader` (default: the person whose upload / copy / move triggered it) or `owner`
  (the person who created the rule).
- **Enabled** switch.

### Behaviour

- **Batching (60 s window).** The first version a rule picks up queues the rule's job (`auto_review_start`,
  interactive lane) to run 60 seconds later (`SITEKEEP_AUTO_REVIEW_BATCH_SECONDS`). Every version the rule picks up
  until then joins the batch, and the job starts **one review per rule and initiator** with all of them. A
  multi-file upload, or a person uploading a set one by one, gets one review rather than one per file. A time window
  was chosen over the upload request because uploads from the web arrive as several requests and copies / moves are
  separate calls. Of several versions of one file in a batch, only the newest is reviewed.
- **Idempotent.** One item per rule and file version (`auto_review_items`, unique): a repeated event, or the same
  version moved into the folder again, is not queued twice. Items are marked `started` in the transaction that
  creates the review, so a retried job does not start a second review.
- **No loops.** Reviews copy or move their approved files directly (`review-finalization.ts`), not through the
  upload / copy / move paths that feed the rules, so a review's own copies never trigger a rule.
- **Permissions.** The initiator must be an active project member who may start the review: the reviews module on,
  view on each file's folder and everything a manual start checks (template, assignees, ISO 19650 transition). When
  not, nothing starts for those files: the item is `denied` (or `failed` when the template refuses the start), an
  `auto_review.denied` / `auto_review.failed` audit entry is written, and the rule owner gets a notification that
  links to the rules page. An upload-only member who uploads into a rule's folder is the typical case; choose
  initiator `owner` for such folders.
- **Not triggered by** Forma Sync imports (`via: "autodesk"`: Forma ran its own reviews on them, #208) and editor
  autosaves.
- The review is an ordinary review: assignment notifications, workflow e-mails (#192), delegation and reminders work as
  for a manual one. `review.started` carries `autoReviewRuleId`; `auto_review.started` records the rule, files,
  events and initiator mode.

### API (project administrators)

| | |
|---|---|
| `GET /projects/:pid/auto-review-rules` | Rules with folders, template, owner and last run |
| `POST /projects/:pid/auto-review-rules` | Create (`name, folderIds, includeSubfolders, events, templateId, titlePattern, initiator, enabled`) |
| `PATCH /projects/:pid/auto-review-rules/:id` | Change; `folderIds` replaces, `addFolderIds` adds |
| `DELETE /projects/:pid/auto-review-rules/:id` | Delete (its reviews stay) |
| `GET /projects/:pid/auto-review-rules/:id/runs` | The last 100 items and what became of them |
| `POST /projects/:pid/auto-review-rules/test` | Which folders and files a rule covers, and the title it would give |
| `POST /projects/:pid/auto-review-rules/folders-by-path` | Folders whose path matches a pattern (bulk helper) |

Audit: `auto_review_rule.created / updated / deleted`, `auto_review.started / denied / failed`.

MCP: `cde_auto_review_rules_list`, `cde_auto_review_rule_save` (create or change; `folderPattern` adds folders by
path), `cde_auto_review_rule_test`, `cde_auto_review_rule_delete`.

UI: Project Settings → Otomatik İnceleme Kuralları (advanced settings): list, create / edit, on / off, test, recent runs.

Forma's automate API answers 403 to external clients, so Forma Sync cannot read Forma's rules; they are set up here
(by hand or with the MCP tool and a path pattern per discipline).
