# Security classes (ISO 19650-5)

Every folder and file carries a **security class** (güvenlik sınıfı). The class says how sensitive the
information is and what may happen to it: who sees it, who downloads or shares it, whether it may leave
through an outside connection, whether it is watermarked and whether every access is logged. Issue #279;
ISO 19650 mapping: [ISO 19650-5](../compliance/ISO19650.md#iso-19650-5-security-classification).

## The classes

A project starts with three classes (no rows in the database until an administrator saves the list):

| Code | Name (tr / en) | Rules |
|---|---|---|
| `open` | Açık / Public | none |
| `internal` | Kurum İçi / Internal | no public link (restrictShare) |
| `sensitive` | Hassas / Sensitive | every rule |

**Project Settings → CDE → Security Classes**: project administrators rename, add, remove and order
the classes (the order is the rank: lower in the list = more restricted), switch the rules of each and
choose the **allowed roles** (project roles or task teams) that the rules do not hold back. Project
administrators are never held back. A class still used by a folder or file cannot be removed (409); a
code no longer in the list counts as the most restricted class, so removing a class never opens its files.

| Rule | Members outside the allowed roles |
|---|---|
| `hideFromOthers` | do not see the folder or file at all: 404, left out of folder contents, search, reports, models, OpenCDE, ZIP |
| `restrictDownload` | no download (original, IFC, PDF merge), no copy, no ZIP, no download of review or work attachments |
| `restrictShare` | no public share link or external transmittal; a project bridge does not carry the file to the other project; a link made earlier stops serving it when the class was raised and its maker is not allowed |
| `restrictOutbound` | the content does not go to outside connections: requests with an API token (the MCP server, scripts) or an OAuth client (OpenCDE) get metadata only; AI features (naming suggestion, specification register, comparison summary, model questions) fall back to their rule-based result; modules (Forma / ACC sync) check `requireClassAllows(…, "restrictOutbound")` from the SDK; Connect 0.16.0 never pushes such a file to ACC, for anyone: the push is skipped, shown as a `security_class` conflict on Forma Eşitleme and audited (`autodesk.push_skipped`, [FORMA_SYNC.md](FORMA_SYNC.md#security-classes-connect-0160)) |

and, for everyone:

| Rule | Effect |
|---|---|
| `watermark` | PDF downloads and the PDF viewer get one line (class · person · time UTC) diagonally over every page and along the bottom edge; other viewers lay the same line over the content (`watermark` in the file and preview responses) |
| `logAccess` | every opening is written to the audit log as `file.class_access` (kind: metadata, preview, pdf, media, model, content, download, copy; via: session, api, oauth), without the 15-minute merging of `file.viewed` |

## Inheritance, raising and lowering

- A folder's class is its own, else the nearest folder above that sets one, else the least restricted class.
- A file's class is its own, else its folder's.
- Anyone who may edit a file (manage a folder) can **raise** its class; **lowering** (a lower class, or
  back to inherited when that is lower) is for project administrators only (403 otherwise).
- A move that would lower the class of a file or folder that only inherits it keeps the old class on
  the item itself, unless a project administrator moves it.
- A copy keeps the class of its source unless the target folder's is the same or higher.
- Every change is logged: `file.security_class_changed`, `folder.security_class_changed` (from, to, own
  before and after, moved), `project.security_classes_updated` (the list before and after).

## Where it shows

- File list: a badge in the status column for files and folders above the base class.
- File drawer: the badge and the **Güvenlik sınıfı** select; folder settings: the same select.
- Viewer bar: the badge and the watermark over the viewer.
- Send: the transmittal form lists the files with their class; the share dialog warns for files whose
  class limits sharing.
- Search: **Güvenlik sınıfı** filter (`securityClass=internal,sensitive`); reports: the **Güvenlik
  Sınıfı** field of the files dataset.

## API

- `GET /api/v1/projects/:pid/security-classes` (members; allowed roles only for administrators),
  `PUT …` `{ classes: [...] }` (project administrators).
- Files and folders: `securityClass` (effective code), `securityClassName`, `securityClassOwn` (null =
  inherited); `PATCH /files/:id` and `PATCH /folders/:fid` take `securityClass` (code or null);
  `POST /folders` takes it too. `GET /files/:id` also returns `canDownload` and `watermark`.
- MCP: `cde_security_classes_list`; `cde_file_update` and `cde_folder_update` take `securityClass`.
- OpenCDE Documents metadata: `Güvenlik Sınıfı` / `Security class` (name) and `security_class` (code).

Storage: `project_security_classes`, `folders.security_class`, `files.security_class` (migration
`0081_security_classes`). Code: `packages/shared/src/kernel/security-classes.ts` (list, ranks, rules),
`FolderTree` in `apps/server/src/core/security/access.ts` (inheritance; `permission()` applies
`hideFromOthers` to folders), `apps/server/src/core/security/security-classes.ts` (route checks, access
log, watermark text), `apps/server/src/previews/watermark.ts` (PDF watermark).

## Limits

- Watermarks are burnt into PDFs only; images, office files and models are watermarked on screen.
- Office editing in the browser (Connect WOPI): `hideFromOthers` answers 404 to a member outside the allowed roles,
  `restrictDownload` opens the file without export and print (`DisableExport`, `DisablePrint`). The office editor is
  the installation's own server set by the administrator, so `restrictOutbound` does not stop it.
- AI is refused for a restricted class whatever the model (also a local one); allow a role if a team
  needs it.
- The class of a file attached to an existing review or work is checked when the attachment is
  downloaded; the record itself stays visible to its participants.
- A project export carries the list (project.json `securityClasses`, allowed roles as members.json
  role ids) and the class of each folder and file; a restore remaps the roles and drops the ones not in
  the package. Exports made before #279 restore with the default list and no classes.
