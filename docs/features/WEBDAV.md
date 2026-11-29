# Desktop view (WebDAV)

SiteKeep documents as a network folder in Windows Explorer, macOS Finder and WebDAV clients (#207, priority 3, "Desktop sync"; saving: #307). Both reading and saving are **off by default**.

## Switches

| Switch (Yönetim → Gizlilik Merkezi → Dış Bağlantılar) | Default | Effect |
| --- | --- | --- |
| **Masaüstü Görünümü (WebDAV)** (`webdav`) | off | Off: every DAV address answers 404. On: the view can be browsed and files downloaded. |
| **Masaüstü Görünümü: Kaydetme (WebDAV yazma)** (`webdav_write`) | off | Off: the view is read-only (the server announces DAV class 1, so Explorer and Finder mount it read-only; writes answer 405). On: saving as described below. Only works while the view is on. |

- `SITEKEEP_WEBDAV_WRITE=off` (also `0`, `false`, `no`) in the server environment keeps saving off whatever the switch says; the switch is then shown off and cannot be changed.
- The kill switch suspends API keys and therefore the whole view.
- **Why saving is off by default:** the read-only view never ran on an installation before saving arrived, and saving from a desktop client creates versions, folders and deletions in the project with only an API key. An administrator turns it on deliberately, after deciding which users get write keys.
- Both switch changes are audited (`privacy.connection_updated`).

## Address and sign-in

- **Address:** `https://<server>/api/v1/dav/` → one folder per project (project code) → the project's folders → the current version of each file.
- **Sign-in:** a personal API key (Hesabım → API Anahtarları) as the **password** of Basic authentication; the user name is ignored. A **read** key can browse and download; saving needs a **write** key (the administrator must allow write keys under API / MCP settings). Browser session tokens are never accepted as a Basic password. HTTPS only in production (Basic sends the key with every request; Windows refuses Basic over plain HTTP).

## Permissions

Exactly the app's: projects the key's user is a member of (system administrators: all active ones), within the key's project limit; folders the user can see (WIP team rule, security classes); files as in the folder view (upload-only users see their own files); downloads need download rights and the security class's permission (a watermarked class stamps PDFs as in the app). Deleted files and archived projects never appear; anything hidden answers 404. Closed or archived projects refuse every write.

## What saving does

Every write goes through the same service functions as the app's routes, with the same rules and the same audit entries (with `via: "webdav"` where the entry has details):

| WebDAV | SiteKeep | Rules |
| --- | --- | --- |
| `PUT` on an existing document | **new version** (Vn+1); history is never overwritten | upload right, edit right or own file, review gate, naming standard, CDE state and code guards, required attributes, editor lock; then previews, search text, drawing sheets, IFC conversion, automatic reviews and notifications as for an upload (`file.version_added`) |
| `PUT` on a new name | new document (V1) | upload right on the folder, review gate, naming standard of the folder (its naming mode), CDE guards, required attributes (`file.uploaded`) |
| `MKCOL` | new folder | manage right on the parent (as in the app) |
| `MOVE` of a document | rename / move | edit right, upload right on the target folder, ISO 19650 transition rules, review gate, naming standard, document code, security class rules |
| `MOVE` of a folder | rename / move | manage right on the folder and the new parent |
| `COPY` of a document | copy as a new document | view and download right and security class on the source, upload right, gate, naming standard, attributes on the target |
| `DELETE` | document or folder to the trash (soft delete) | edit right (document) or manage right (folder) |
| `LOCK` / `UNLOCK` | the app's editor lock (`wopi_locks`, editor `webdav`) | only someone who may add a version can lock; while locked nobody else can save a version (WebDAV, web upload or a browser editor) or rename / delete it through WebDAV; the web app shows who holds it. Default 30 minutes, at most 60; clients refresh. |
| `PROPPATCH` | nothing stored | answered 200 for every property (Windows sets file times after a save) |

Refusals: a rule of the app that refuses (permission, naming standard, gate, missing required attribute, CDE guard) answers **403** with the app's reason in the body; a folder on the way that does not exist **409**; a file locked by someone else **423**; a file over the upload limit **413**; Overwrite: F on an existing target **412**.

Not offered (403, with a reason): copying folders; replacing a document or folder by another one with `MOVE` / `COPY` (that would delete history; delete it in the app first or choose another name); moving or copying to another project; changing the top level (projects).

Not stored:
- **Identical content:** a `PUT` with the same bytes as the current version adds no version.
- **Empty bodies:** Explorer and Finder create an empty file before writing it. An empty `PUT` on a new name shows an empty placeholder to that user (for an hour) and creates no document; the first non-empty `PUT` creates version 1. An empty `PUT` on an existing document is ignored.

## Temporary and system files

Files desktop clients write next to documents never become documents: `~$*` (Office owner files), `.~lock.*#` (LibreOffice), `._*` (macOS AppleDouble), `.DS_Store`, `Thumbs.db`, `desktop.ini`, `*.tmp` / `*.temp` / `*.swp` / `*.wbk`, Finder's `.TemporaryItems` etc., and Excel's 8-hex-digit temporary names. They are accepted (upload right on the folder needed), kept for the user who wrote them only (an hour, in the server's memory, content in storage) and can be read back, renamed and deleted by that user.

**Office "safe save"** (Word / Excel / PowerPoint on a mapped drive): the client writes the new content to a temporary file, renames the document to a temporary name, renames the temporary file to the document's name and deletes the backup. SiteKeep turns this into **one new version of the same document**: renaming a document to a temporary name only hides it from that user for five minutes (its content stays readable under the temporary name); renaming the temporary file onto the document's name adds the version (allowed even with `Overwrite: F`); deleting the backup removes only the temporary file. Other users see the document throughout.

The temporary files, placeholders and "set aside" marks live in the memory of the server process: a restart forgets them (documents are never affected), and with several server processes a client must stay on one (sticky sessions).

## Large files

`PUT` bodies stream straight to storage (local disk or GCS) without being held in memory; the upload limit of the app (`maxUploadBytes`, default 20 GB) applies, checked against Content-Length and while streaming. XML bodies (PROPFIND, LOCK, PROPPATCH) are limited to 1 MB.

## Connecting

Before connecting, an administrator turns on the view (and saving, if wanted) and allows write API keys; the user makes a key in Hesabım → API Anahtarları (scope "Yazma" to save).

- **Windows (Explorer):** Bu Bilgisayar → Ağ sürücüsüne bağlan → Klasör: `https://<server>/api/v1/dav/` → "Farklı kimlik bilgileri kullanarak bağlan" → user name anything, password = the API key. Or "Ağ konumu ekle" with the same address. With saving on, files open from the drive in Office save back as new versions. Windows' WebDAV client limits files to 50 MB by default (`HKLM\SYSTEM\CurrentControlSet\Services\WebClient\Parameters\FileSizeLimitInBytes`, then restart the WebClient service).
- **macOS (Finder):** Git → Sunucuya Bağlan (⌘K) → `https://<server>/api/v1/dav/` → Bağlan → "Kayıtlı Kullanıcı", name anything, password = the API key. With saving off, Finder mounts read-only.
- **rclone / Cyberduck / WinSCP:** WebDAV, vendor "other", same address and credentials (`rclone obscure` for the key in rclone's config).

## Next steps

1. A desktop sync client (on-demand files, offline copies), or rclone `bisync` on top of this view.
2. Per-project switch and IP allow-list for the view.
3. Shared state for temporary files when SiteKeep runs several server processes.
