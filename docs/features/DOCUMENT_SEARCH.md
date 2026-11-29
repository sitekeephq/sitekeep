# Document search

Search the project's files by name, attribute values and the text of the current version, with
filters, from the **Ara ve Süz** (Search and Filter) panel of Dokümanlar. Searches can be saved, and
a project administrator shares them. Community ([map](../MAP.md#2-community-or-enterprise)); issue
#191.

## The panel

**Dokümanlar → Ara ve Süz** opens a panel on the right (the whole screen on a phone; it closes when
the search runs). The search box in the toolbar still filters the open folder as you type; Enter
searches with the panel's settings.

- **Where:** this folder, all folders, or selected folders (a folder picker); **Alt Klasörler**
  (subfolders, on by default); **İçerikte de Ara** (content too, on by default); **Silinen Öğeler**
  (the recycle bin; project administrators).
- **Recent searches:** the last five searches of this browser, per project (kept in the browser only).
- **Filters:** file types, ISO 19650 state (WIP / Shared / Published / Archived, from the folder),
  suitability and revision code of the current version (`*` allowed: `P01*`), uploader and the
  uploader's company, last updated (current version uploaded or its codes set) and version added (any
  version of the file added in the range) date ranges, version number (`3` or `2-5`), review result
  (approved, approved with comments, reviewed, revise and resubmit, rejected, in review, not
  reviewed), locked for editing (Office Online lock), and attribute filters added with **+ Öznitelik
  ekle** (list, date and number attributes match exactly, text attributes by part).
- **İsimlendirme alanları** (naming fields): one row per field of the project's naming standards
  (Proje, Alan, Disiplin, Doküman Tipi, Aşama…), filled from the file names. List fields offer the
  codes of the standard with their labels ("01 — Kaba İnşaat"), text and number fields the values
  found in names the caller can see. Codes picked in one field are ORed, fields ANDed:
  DİSİPLİN = 01 and AŞAMA = K. Hidden when the project has no naming standard.
- **Values and counts** (29.11): every filter with values is a multi-select with the number of files
  in scope beside each value ("S2 (412)"); values without files are hidden. Up to ten values are
  buttons, more a type-to-find list with check boxes. File types, suitability codes, uploaders and
  companies are those found in scope (not the 71 members of the project); list attributes are
  multi-selects of their own with **(boş)** for files without a value; naming fields likewise. A
  filter's counts ignore its own choice, so its other values stay offered. Text attributes and the
  revision offer the values found (autocomplete); **Yalnız Son Revizyon** keeps, of the copies of one
  document (review copies share the container), the one changed last. Date ranges have **Son 7 gün**,
  **Bu ay**, **Bu yıl**.
- **Live count:** "~240 dosya" beside **Ara** follows the text and the filters as they change.
- **Tags above the results:** the filters of the search shown, each removable, and **Tümünü
  temizle**.
- The panel keeps its own copy of the settings and hands them to the page after a short pause, so
  typing does not re-render a large folder's file table on every key (the 29.11 report of a frozen
  tab).
- **Aramayı Kaydet** saves the search under a name.

## Query language

| Write | Finds |
|---|---|
| `kolon kiriş` | files with both words (AND; `AND` / `VE` may be written) |
| `kolon OR kiriş` | either word (`VEYA` too) |
| `istasyon NOT taslak`, `istasyon -taslak` | the first without the second (`DEĞİL` too; `-` before a word, a "phrase" or a group) |
| `(kolon OR kiriş) NOT taslak` | parentheses group |
| `"zemin etüdü"` | the exact phrase |
| `rapor*`, `P01*`, `*tasyon` | `*` stands for any characters |
| `S02-000-K-401-A`, `K-401 OR K-301` | a code is one term: its parts in order, any one separator between them (`K-401` also finds `K_401`, `K.401`, `K 401` in the text) |

Operators count only in capitals, so ordinary words stay words. A query that cannot be read (`AND`
alone, `a OR`, `NOT` at the end, `((`, `()`, only `*`) is not run: the panel says **Sorgu
anlaşılamadı** with the reason and the API answers 400 with the same message (before 29.11 it
silently returned every file). Every term matches part of the file
name or of an attribute value (Turkish İ/I/ı/i alike). In the **text**, a term finds words that start
with it (`istasyon` finds "istasyonu", `etüt` does not find "zeminetüdü"); start it with `*` to find
it inside words. The panel shows how a query with operators was read ("Aranan: …").

## Results

- The title says where was searched; the number of files; 50 per page with paging.
- Matched terms are highlighted in the name, the excerpt and the attributes.
- A badge says where the file matched: **Ad** (name), **Öznitelik** (attribute), **İçerik** (content).
- The excerpt is clean text (XML/HTML tags and entities removed) around the first match; in a PDF it
  carries the page (**s. 4**).
- Sort by relevance (default with text), in tiers: the document code or the name without extension
  **equal** to a term (the drawing whose code was typed is first), then **starting** with one, then
  matches in the **name**, then **attributes**, then the **content**; text rank and recency order
  files within a tier. Name, date or size, ascending or descending, can be chosen instead.
- **Aynı Doküman Koduna Göre Grupla** (`group=1`): one result per document (same document code, or
  the same name without extension), the best match shown with the other formats under it (**Diğer
  biçimler: .dwg**); the count and paging count documents.
- Selected results: **ZIP**, **İnceleme Başlat**, **Gönderim Formu Oluştur** (the chosen files are
  linked to a new transmittal when the transmittals module is on) and delete, as in a folder.

## Saved searches

- Personal by default: in the panel's **Kayıtlı Aramalar** tab and under the folder tree
  (**Kayıtlı Aramalar** node); one click runs one.
- A project administrator shares a saved search with members, companies on the project or the whole
  project (**Paylaş**). The owner and project administrators see whom it is shared with; others see
  only who shared it. The owner and project administrators delete it.
- Only the parameters are stored. Whoever runs a shared search sees only what their own permissions
  allow: selected folders they cannot see are skipped.

## Permissions

The folder permission filter runs inside the database query: the files of folders the caller cannot
read never take part in the count, the ranking, the excerpts or the paging. Upload-only users find
only their own files in those folders, as in the folder listing. The task team WIP rule
([task teams](TASK_TEAMS.md)) applies. A single `folderId` the caller cannot see is 404, as before.
The recycle bin scope needs a project administrator (403 otherwise), like the recycle bin.

## API

`GET /api/v1/projects/:pid/search` (also used by the "Ask" assistant and the file pickers):

| Parameter | |
|---|---|
| `q` | query (at most 200 characters) |
| `content=0` | names and attributes only |
| `folderId`, `subfolders=0` | one folder (with subfolders by default) |
| `folderIds=a,b` | selected folders |
| `ext=pdf,dwg` | file types |
| `attr.<name>=<value>` | attribute filter |
| `attrIn.<name>=a&attrIn.<name>=b` | any of these values (`__empty__`: no value) |
| `latest=1` | only the latest file of each document (container) |
| `code.<field>=01,02` | naming standard field (codes ORed; several fields ANDed) |
| `state=wip,shared` | ISO 19650 state |
| `suitability=S2,A1`, `revision=P01*` | codes of the current version |
| `uploadedBy=<user ids>`, `company=<company ids>` | uploader, uploader's company |
| `updatedFrom`, `updatedTo`, `addedFrom`, `addedTo` | days (YYYY-MM-DD, `REPORT_TZ`, default Europe/Istanbul) |
| `version=3` or `2-5` | current version number |
| `review=approved,pending,none` | review result |
| `locked=1`, `trash=1` | locked files; recycle bin |
| `group=1` | one result per document code; the others in `siblings` |
| `sort=relevance\|name\|date\|size`, `dir=asc\|desc`, `offset`, `limit` (≤ 1000, default 200) | order and paging |

The answer: `results` (file, `folderPath`, `snippet`, `page`, `matchedIn`, `deletedAt` in the bin,
`siblings` when grouped),
`total`, `offset`, `limit`, `truncated` (another page exists) and `terms` (to highlight).

Saved searches: `GET/POST /projects/:pid/saved-searches`, `PATCH/DELETE …/:id`, `PUT …/:id/shares`
(`{ shares: [{ subjectType: "user" | "company" | "project", subjectId }] }`, project administrators;
audited as `saved_search.shared`).

Facets: `GET /projects/:pid/search/facets` (the search's parameters) → `{ total, ext, states,
suitability, revisions, uploadedBy, companies, attrs, codes }`, each a list of `{ value, count,
label? }` without zero counts; one query reads the matching files with a flag per filter (at most
50 000 files are read for the counts; `total` stays exact).

Naming fields: `GET /projects/:pid/search/name-fields` → `{ fields: [{ name, type, values: [{ code,
label? }] }], pending }` (`pending`: visible files whose names are still being read).

MCP / AI tools: **`cde_documents_search`** takes the query and the main filters (folder, content,
types, attributes, naming fields (`codes`), states, suitability, revision, updated range, review
result, sort, paging).

## IFC properties

Model elements can be found by a property value across the project's models:
`GET /api/v1/projects/:pid/search/elements?q=Pset_DoorCommon.FireRating = EI60` (text form; `~` or
`:` for "contains", e.g. `FireRating ~ EI`), or `?property=…&op==|contains&value=…`; `limit` ≤ 500
(default 100). The property is the full `Pset.Name` key or the name alone (every set that has it);
equality ignores case, spaces and dashes and compares numbers by value, like "Modele sor".

- **Scope**: the current versions of the model files (IFC, and formats a module converts to IFC) the
  caller can see, newest first, at most 50 models: the same folder permissions as the file search.
- **Index availability**: only element indexes that exist are read. A model without one (still
  being indexed, or never) is listed in `skipped` with reason `pending`; an index made before
  properties were kept, with reason `old`. Search never queues indexing.
- **Answer**: `results` (GlobalId, name, IFC class, storey, the matched property key and value, the
  model file, folder path and version), `total` (all matches), `truncated`, `models` (searched) and
  `skipped`.
- **MCP**: `cde_model_elements_search` (`property`, `op`, `value`, `limit`).

## How it works

- Matching: names and attribute values with `LIKE` on folded text; on PostgreSQL the `pg_trgm` GIN
  indexes of migration 0061 serve them. Text: `version_texts.tsv`, a generated `tsvector` (simple
  configuration, folded like `foldTr`, `/ - _ . , ; :` read as spaces, the first 100 000 characters)
  with a GIN index answers a word prefix (`istasyon:*`) and a phrase or a code as a phrase query of
  its words in order (`2d <-> k <-> 401:*`) by the index alone; an inner `*` is checked against the
  words of the text, and a leading `*` with `LIKE` alone (trigram index). Each term's text matches are
  computed once per query; the excerpt query folds each text once.
- There is no 5 000-row scan limit any more; the count is exact.
- PGlite (tests, small installs) runs the same queries; it has no `pg_trgm`, so the trigram part
  scans.
- PDF text keeps a form feed between pages, which gives the page of a match. PDFs indexed before
  this change show no page until their text is read again.

- Naming fields: `files.name_fields` (jsonb, GIN `jsonb_path_ops`, migration 0072) holds the fields
  the name gives under the standard of its folder (the folder's own or inherited, else the
  project's container standard; `{}` when the name follows none). Upload, rename, move, copy and
  approved review copies write it with the document code. Any other change of the name or folder
  clears it (trigger `files_name_fields_reset`), and so does a change of a naming standard, of a
  folder's standard or parent, or of the container standard. The `name_fields_index` job (bulk lane,
  retryable, idempotent, 500 files per batch) reads the names left; the server queues it at start
  while any file is not read, which fills existing files. A filter is `name_fields @> {"Disiplin":"01"}`.

## OCR

Scanned PDFs are searchable: pages without a text layer are read with OCR, offline, by the engine of
[drawing sheets OCR](SHEETS.md#ocr) (tesseract.js with the bundled English and Turkish "best_int"
models; nothing is downloaded), here the whole page.

- **When**: the text of a PDF version is read at upload (the "text" preview); when pages have no text
  layer, the `pdf_ocr` job is queued in the bulk lane. Its text goes into the search text at its page,
  so "s. N" and the excerpt work, and per page into `version_ocr` (migration 0073), so reading the PDF
  again puts it back without OCR. Results whose excerpt comes from such a page show an **OCR** badge
  (`ocr: true` in the API and `cde_documents_search`).
- **Limits per file**: `SITEKEEP_SEARCH_OCR_MAX_PAGES` scanned pages (default 50),
  `SITEKEEP_SEARCH_OCR_MAX_MB` (default 200; a larger file is skipped) and
  `SITEKEEP_SEARCH_OCR_MAX_SECONDS` for the whole file (default 900). Pages read before a limit count.
- **Status** per version (`version_ocr.status`): `queued`, `done`, `partial` (reason `page_limit`,
  `time_limit` or `page_error`), `skipped` (`too_large`, `disabled`, `unreadable`: password or broken
  PDF) or `failed` (the error; transient failures are retried by the job queue).
- **Switches**: `SITEKEEP_SEARCH_OCR=off` on the server, and the installation's OCR switch
  (Administration → Privacy; `SITEKEEP_SHEETS_OCR=off`). When off, versions are skipped as `disabled`.
- **Idempotent**: a version already read (done, partial, skipped) is not read again; the job can be
  retried safely.
- **Existing PDFs** are not read by themselves. A project administrator starts it:
  `POST /api/v1/projects/:pid/search/ocr` (audited as `search.ocr_backfill`; `GET` gives the counts
  per status, the pages read, the switch and the limits), or on the server
  `DATABASE_URL=… npm run search:ocr-backfill -w @sitekeep/server -- <project code> | --all`. The
  backfill queues the current PDF versions without an OCR result whose text is missing or has an
  empty page (at most 5 000 per run; run it again for more).

### Measured

`npm run perf:search -w @sitekeep/server` (DATABASE_URL = an empty PostgreSQL database) seeds 50 000
files with 100 000 versions and text for each current version, then times searches through the API:
see the pull request for the figures. Queries matching a word or code stay well under a second; a
leading or inner `*` matched against nearly every text of a 100 000-version project takes one to
three seconds.

## Not yet

One box searching issues, RFIs and correspondence is a follow-up of issue #191. In the Ctrl+K box a
property query (`FireRating = EI60`, `Malzeme ~ beton`) lists model elements by property value.

Tests: `apps/server/test/documents/search.test.ts` and `search-ranking.test.ts` (also against
PostgreSQL with `SEARCH_TEST_DATABASE_URL`), `apps/server/test/documents/search-name-fields.test.ts`, `apps/server/test/documents/element-search.test.ts`, `apps/server/test/documents/search-ocr.test.ts`, `apps/server/test/documents/docs-plus.test.ts`,
`packages/shared/test/search.test.ts`, `e2e/specs/document-search.spec.ts`,
`e2e/specs/mobile-document-search.spec.ts`.
