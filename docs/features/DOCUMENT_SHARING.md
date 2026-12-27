# Document sharing: external links and external transmittals

People who have no SiteKeep account (a supplier, an authority, a client) can receive documents by a link. Members of the
project use the normal address of the file instead.

## For users

In Dokümanlar, select files (or open a file's "⋮" menu) and choose **Paylaş / Share**. The dialog has three tabs:

- **Project members.** Copies the file's address in SiteKeep. The person must be signed in and have access to the folder.
- **External link.** Creates a link anyone can open without signing in. Choose how long it is valid (up to the
  limit the administrator set, 90 days by default) and, if you want, a password (at least 8 characters). Send the
  password in a separate message. The link is shown once, in the dialog; SiteKeep stores only a fingerprint of it.
- **To recipients (external transmittal).** One link per recipient, all for the same files. The list under the dialog shows,
  for each recipient, when the link was first opened ("Opened") and when files were downloaded ("Downloaded"), with
  counts. With a mail server configured, the links can also be sent by e-mail (the password never goes in the mail).

Above the external tabs the dialog shows a small preview of the files going into the link, so you can check you
picked the right ones: the first page of a PDF, of a Word, Excel or PowerPoint file (through its PDF, when the
administrator configured an office converter; while it is being made the card says "Önizleme hazırlanıyor") and the
image itself. Models (IFC, Revit) and drawings (DWG/DXF) show the small picture the server draws of them after the
conversion or the 2D scene (VIEWERS.md#file-thumbnails); while it is being made the card says "Önizleme hazırlanıyor",
and without one (or for other files) it shows the file type. With many files the first six are shown and the rest
counted.

The list of links of a file shows every link (yours; a project administrator sees all), its status (active, expired,
revoked) and **Revoke**. A revoked link stops working at once.

The page behind a link is `/share#<key>`. The key is in the fragment, so it is not sent to the server in the address
and does not leave in a Referer header. The page asks for the password, lists the files, shows them and downloads them.

### View in the browser

Next to **Download**, PDFs, office files (Word, Excel, PowerPoint, OpenDocument), images, models and drawings have
**Görüntüle / View**. It shows the file on the page without downloading it: a PDF's pages (the first 30; download for
the rest), an office file through its PDF, an image as itself, a model in 3D and a drawing in 2D. When the office PDF
is not made yet the page says so ("Önizleme hazırlanıyor") and checks again for two minutes; when it cannot be made
(no converter, or the conversion failed) it says "Önizleme yok, indirin". Archives and other files are only
downloaded.

- **Models** (IFC, and the formats a module converts to IFC, such as Revit `.rvt` with Connect) open in a read-only
  3D viewer, the same engine as Model Görüntüleyici: orbit, zoom, **Fit**, the model tree and the properties of the
  element picked. A Revit model with a views list opens in the 3D view chosen in Revit, and a picker switches between
  its 3D views and "All elements". No issues, markups, saved views or other project data. The model is shown once its
  conversion is ready; while it is converting the page says it is being prepared, and a failed conversion says
  "download it".
- **Drawings** (DWG, DXF) open in a read-only 2D viewer from the drawing's prebuilt 2D scene, the one the in-app CAD
  viewer loads: pan, zoom, **Fit**, model space only, light or dark background; frozen and off layers start hidden.
  While the DXF or the scene is being made the page waits; a drawing without a current scene (a failed conversion, a
  version from before the 2D scene that nobody has opened in SiteKeep since) is only downloaded.

The 3D and 2D viewers are separate chunks, loaded only when View is clicked on a model or a drawing.

Viewing counts as **opened** in the dialog's list, never as downloaded. A file whose security class asks for a
watermark is shown with its PDF stamped (class, recipient, time); such an image, model or drawing is not shown, only
downloaded ("Bu dosyanın güvenlik sınıfı filigran istiyor…"): a 3D or 2D view cannot carry the watermark, and the
download is what the class controls.

### Thumbnails

Each file on the page has a small picture before its name: a PDF's first page, an office file's first page (through
its PDF), an image scaled down, a model's or a drawing's picture (the same one the file cards show). The server draws
them (480 × 360 WebP, stored with the version's previews as kind `thumb`); the browser never gets the file for them.
Pictures are asked for only as rows scroll into view, two at a time, at a fixed 64 × 48 size (phones too). One still
being made shows a placeholder and is checked again every 4 seconds for a minute; one that cannot be made (no
converter for an office file, a failed drawing, an SVG, an image larger than 50 MP or 40 MB, a PDF larger than
200 MB) shows the file type.

PDFs, office files and images get theirs lazily, the first time a link's page asks (they are not in the start-up
backfill); an office file without its PDF has it asked for as View would (at most once per version). A file whose
security class asks for a watermark gets no picture (it could not carry the stamp), nor does a file the link may not
serve; the page shows its type. Pictures are not **opened**, not **downloaded** and not audited.

### Link preview

A link pasted into WhatsApp, Teams, Slack, Outlook and the like shows a generic SiteKeep card: "SiteKeep – Shared
files" / "SiteKeep – Size dosya paylaşıldı" (by the app's `Accept-Language`), a one-line description and the SiteKeep
picture (`/brand/sitekeep-og.png`, 1200 × 630). Never a file, project or sender name: the app fetching the card does
not send the address fragment, so the server cannot tell one link from another. `index.html` carries generic Open
Graph and Twitter tags; for `/share` the server puts in the card (`apps/server/src/app/open-graph.ts`). `og:image` must
be an absolute address: the server uses `CDE_PUBLIC_URL` (or `PUBLIC_URL`) when set, else the address the request came
to (`X-Forwarded-Proto` / `X-Forwarded-Host`, then `Host`). Set `CDE_PUBLIC_URL` behind a proxy that rewrites them.
The same in Community and Enterprise (core code and assets).

#### What a recipient can take from a model or drawing view

View never sends the original file (`.rvt`, `.ifc`, `.dwg`, `.dxf`). But what the viewer needs is close to it: a
model's Fragments carry its geometry, its element tree and its properties (everything the properties panel shows),
and the Revit views list carries the views' names, cameras and hidden elements. A drawing's 2D scene carries the
drawn geometry (lines, fills, text as shapes) per layer, not the DXF's entities, blocks or attributes. A recipient
with the browser's developer tools can save these files during the session, and a determined one can turn the
Fragments back into a usable model. View is therefore offered on exactly the files the link may download (the same
security class rule), never on more: treat "can view" like "can download" when deciding what to share.

## Security

| Rule | How |
|---|---|
| Unguessable | 256 random bits per link (`sitekeep_share_…`), one link per recipient. |
| Hashed at rest | Only the SHA-256 of the key is stored; the key is shown once. The password is stored with the same scrypt hash as account passwords. |
| Expiry enforced on the server | Every request checks `expires_at`; the client's clock plays no part. A link has at most `maxDays` of life. |
| Revocable | `DELETE /projects/:pid/shares/:id` by its creator or a project administrator; also stops downloads already prepared. |
| Rate limited | 20 unknown keys or wrong passwords per client address in 10 minutes; 8 wrong passwords per link in 15 minutes (the link then waits, whoever asks). In memory per server process. |
| No listing | A link opens only the file versions listed for it. There is no route that lists links, folders or files without a key; unknown, expired and revoked links give the same answer. |
| Download ticket | The file is fetched through a 60-second, single-use address, so the key is not in a download URL or a log. |
| View ticket | **View** goes through the same checks as a download (key, expiry, revocation, the creator still active, password, the link's own file versions only, security class) and gets its own 60-second, single-use address. A view ticket cannot download and a download ticket cannot view. The content is sent inline with `Cache-Control: no-store` and a sandboxing `Content-Security-Policy`. |
| View session (models, drawings) | A model or drawing viewer needs more than one request (the model and its Revit views; the drawing and its model-space variant), so View on a model or drawing opens a **view session** instead of a ticket: 256 random bits, 15 minutes, at most 20 requests, bound to the one link and the one version, and only to that version's viewer data (`model` and `views` for a model, `scene` and `scene-model` for a drawing). Every request checks the link again: expiry, revocation, the creator still active, the administrator switch, the password unchanged since the session began, the version still in the link and not deleted, the security class (refused as a download is refused, and a watermarking class is never served). Any failure ends the session; unknown sessions count against the address like unknown keys. Sessions live in the server process's memory (as tickets do). |
| Thumbnail | `POST /public/shares/thumbnail` takes the key in the body like the other calls and makes the same checks (key, expiry, revocation, the creator still active, the administrator switch, password, the link's own file versions only, security class), and serves only files View may show and whose class asks for no watermark. It answers the server's picture only, never the file, with `Cache-Control: no-store`. A class refusal is not audited (a picture is part of the list, not an attempt to open the file). At most 600 requests per client address in 10 minutes, besides the limits on unknown keys and wrong passwords. |
| Bounded conversion | An office file without its PDF is queued once when a recipient asks and a converter is configured. A PDF already on its way is left alone and a failed one is not tried again from the public page, so a link can cause at most one conversion per shared version. A model or drawing is never converted from a link (nor rebuilt for a newer viewer format): without its viewer data it is only downloaded. |
| Audit | `share.created`, `share.opened`, `share.viewed` (models and drawings once per view session, with `viewer: "model" \| "drawing"`), `share.downloaded` (with the link, recipient, file and version; IP address and user agent as for other audit rows) and `share.revoked`. |
| Permission to share | Only people who may download a file can put it in a link. |
| Administrator switch | Administration → "External document links": off = no new links and existing links stop opening. "Turn Off All External Connections" (Privacy Centre) suspends them too. |

## API

- `GET /sharing/settings` (signed in): switch, longest life, whether links are in use now.
- `GET|PUT /admin/sharing` (administrators): `{ externalLinksEnabled, maxDays }`.
- `GET /projects/:pid/shares`, `POST /projects/:pid/shares`, `DELETE /projects/:pid/shares/:id` (signed in).
  `POST` takes `{ versionIds, title, message?, expiresInDays?, password?, recipients?: [{ name, email? }], sendMail? }`
  and answers with the links (the only time the keys are returned).
- Public: `POST /public/shares/open`, `POST /public/shares/ticket`, `GET /public/shares/file/:ticket`,
  `POST /public/shares/preview` (`{ token, password?, itemId }` → `{ status: "ready" | "pending" | "none", kind: "pdf" | "image" | null, url? }`)
  and `GET /public/shares/view/:ticket` (inline; updates "opened", not "downloaded").
  For a model the preview answers `{ status, kind: "model", url, viewsUrl?, expiresAt }`, for a drawing
  `{ status, kind: "drawing", url, modelSpaceUrl?, wipeoutBelow, expiresAt }`, and for a watermarking class
  `{ status: "none", kind, reason: "watermark" }`. The addresses are `GET /public/shares/session/:session/model|views`
  (Fragments, content-coded as the in-app model; the Revit views JSON) and `…/scene|scene-model` (the gzip 2D scene).
  `POST /public/shares/open` lists with each item what View opens (`view: "pdf" | "office" | "image" | "model" | "drawing" | null`).
  `POST /public/shares/thumbnail` (`{ token, password?, itemId }`) answers the item's picture (`image/webp`), `202 { status }`
  while it is being made, or 404 when there is none.

## Privacy

In the [Privacy Centre](PRIVACY.md) the feature is an inbound connection ("External Document Links") with the number of
open links. The server makes no outbound connection for it, except the optional e-mail through the configured mail
server (purpose `eposta`, detail `kind: share`).
