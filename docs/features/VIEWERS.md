# Viewers (DWG, documents, spreadsheets, presentations…)

Files open inside the system without downloading. Everything runs on the server and in the browser; no internet connection is needed.
All components are open source and redistributable.

**Office files need no extra software on the server.** Word, OpenDocument text, PowerPoint and Excel
files are shown in the browser with open-source libraries. If the server has a **converter** (optional add-on),
two things are added: a PDF with the exact page layout, and previews of legacy binary formats (.doc, .rtf, .ppt, .pps, .odp).

## How it works

- The file list, the file drawer and search results have an **Open** button.
- A single registry decides which viewer opens: `packages/shared/src/viewers.ts`.
- PDFs open in the PDF viewer (`/p/:pid/view/:vid`), IFC files in the model viewer. These have not changed.
  The **2D Take-off** link in the PDF viewer opens the same page with scale and measurement tools ([2D Take-off](2D_TAKEOFF.md)).
- Everything else opens on the `/p/:pid/open/:vid` page. A file without a preview shows a "No Preview — Download" card.
- For some formats the server generates a **preview** after upload (job queue, one job at a time).
  States: `pending`, `processing`, `ready`, `failed`, `unavailable` (tool not installed).
- For office files only the **text** is read after upload (no converter needed). If a converter exists, a PDF is made afterwards as well.
- Previews of older versions are queued the first time they are opened.
- The "view" permission is enough to view. The download permission is not required.

## Supported formats

| Type | Extensions | In the browser (no extra software) | With a converter (optional) | Text indexed for search |
|---|---|---|---|---|
| PDF | pdf | PDF viewer (markup) | — | first 200 pages |
| Word | docx, docm, dotx | Document viewer (docx-preview): pages | "Open in Page Layout (PDF)", markup | from XML |
| OpenDocument text | odt, ott | Simple view: headings, paragraphs, lists, tables, images | "Open in Page Layout (PDF)" | from XML |
| Legacy document | doc, rtf | "Converter Needed for Preview" + download | PDF viewer | from the PDF (converter only) |
| PowerPoint | pptx, pptm, ppsx | Slide viewer (pptx-renderer) | slides from the PDF if available | slides + notes |
| Legacy presentation | ppt, pps, odp | "Converter Needed for Preview" + download | Slide viewer (PDF) | from the PDF (converter only) |
| Spreadsheet | xlsx, xlsm, xlsb, xls, ods, csv, tsv | Spreadsheet viewer (SheetJS, JSON on the server) | "Open in Page Layout (PDF)" | cell values |
| Drawing | dwg, dxf | DWG/DXF viewer | DWG: LibreDWG → DXF | TEXT, MTEXT, attributes, leaders |
| Image | png, jpg, jpeg, gif, webp, bmp, svg, avif | Zoom/pan | — | — |
| Text | txt, log, json, xml, ini, cfg, conf, yaml, yml, ifcxml, bcf, sql | Text with line numbers | — | yes |
| Markdown | md, markdown | Markdown (the component used in Ask) | — | yes |
| Video / audio | mp4, m4v, webm, ogv, mov / mp3, wav, ogg, oga, m4a, aac, flac | HTML5 player | — | — |
| E-mail | eml | Headers, plain-text body, attachment names | — | yes |
| IFC | ifc | Model viewer: walk, plan, section, measure (section below) | — | — |

Other extensions (rvt, nwd, msg, tiff…): "No Preview — Download".

"Open in Page Layout (PDF)" appears only if the PDF is ready or the server has a converter.
Without a converter this button never appears; the file still opens in the browser.

### IFC model viewer

IFC models open in the Model → Viewer tab (`/p/:pid/viewer`). The view runs entirely in the browser with That Open
Components/Fragments and three.js; no internet connection is needed. On desktop, the view cube with orbit, walk and plan
modes, plus the section, measure, visibility, X-Ray and PNG snapshot tools, are in the bar on the right. On phones **Models**,
**Fit** and **Ask the Model** stay at the top; the other tools move to the **⋯ More** menu.

#### Model list

The **Models** panel on the left (a bottom sheet on phones) lists the latest version of every model file, grouped by
folder (`features/coordination/components/ModelListPanel.tsx`, helpers in `model-list.ts`).

- **Search and filters.** A search box (file name or folder, Turkish case folding, every word must match) and chips for
  status (Hazır / İşleniyor / Hata) are always shown; **Filtreler** adds file type, folder, upload date range and, only
  when the project's naming standard has a role / discipline field (ISO 19650 "Role", "Disiplin", "Rol") and some file
  names follow it, the discipline. They are kept in the address: `ara`, `durum=hazir,isleniyor,hata`, `tur=ifc,rvt`,
  `klasor=<folder ids>`, `tarih=YYYY-MM-DD..YYYY-MM-DD`, `disiplin=<codes>`.
- **Several models.** **Tümü / Hiçbiri** open or close the ready models the list shows (with the search and filters);
  each folder header has a box that is checked, empty or mixed. Opening more than 10 models at once asks first. Every
  change is one update of `?v=` computed from the address itself, so quick clicks do not undo each other.
- **Folders** can be collapsed; the closed folders and the panel's scroll position are kept per project for the browser
  tab (sessionStorage).
- **Errors.** A model that cannot be downloaded or drawn gets a "Yüklenemedi" badge (the technical text on hover) and
  **Tekrar Dene** on its row and bottom left; anyone who can view it may retry. A failed conversion shows its reason on
  hover of "Dönüşüm Hatası"; project administrators also get **↻** (convert again, `POST …/versions/:vid/convert-again`,
  for `.ifc` as well as module formats).
- **Live list.** The list reloads when the browser tab gets the focus back, every 8 s while a model waits for or is in
  conversion (30 s while the tab is hidden), and when Dokümanlar changes in another tab of the same browser: every
  successful write under a project's files, folders, versions or trash is announced on the `BroadcastChannel`
  `sitekeep.docs.<project id>` (`shared/lib/docs-channel.ts`). Models that are gone (deleted, moved out of sight) leave
  `?v=` with a short note instead of a 404.
- **Way back.** Opened from Dokümanlar (row badge, file panel, version history), the address carries `from=<folder id>`
  and the panel shows "← <folder>". **Dokümanlar** in the menu opens the folder used last in this browser.

Shortcuts:

| Key | Function |
|---|---|
| `1` / `2` / `3` | Orbit / Walk / Plan |
| `W A S D` or arrow keys | Walk; `Shift` run, `Q`/`E` down/up |
| Double-click | In Orbit/Plan mode, drop to that point and start walking |
| `F` | Fit |
| `K` / `B` | Section plane / section box |
| `M` | Measure length |
| `H` / `I` / `U` | Hide selection / show selection only / show all |
| `X` / `G` | X-Ray / take PNG snapshot |
| `Enter` | Finish area measurement |
| `Esc` | Close help, the active tool or walking, in that order |
| `?` | Shortcuts |

Shortcuts do not work while a text field or dialog is open. In walk mode, clicking the canvas locks mouse look; `Esc` releases it.
On phones the joystick at the bottom left walks, and dragging the screen changes the view direction.

- **Walk:** eye height is 1.7 m above the floor. A downward ray follows the floor; tables/railings higher than 0.5 m do not count as floor.
  If there is no floor below, the height is kept. A forward ray stops forward movement at walls closer than 0.35 m; sideways and backward
  movement continue. Speed is 0.5–6 m/s.
- **Plan:** orthographic top view. Storeys come from the model index, or from the IFC `IfcBuildingStorey` data if needed.
  A horizontal section is placed 1.2 m above the selected storey, and at least 5 cm below the storey above. With several models, storeys come from the first model.
- **Section:** with `K` on, double-clicking a face creates a movable plane; several planes can be switched on and off.
  `B` creates a selection box with a 25 cm margin if there is a selection, otherwise a box around the whole model. Section fill can be turned off for heavy models.
- **Measure:** length with two clicks, angle with three; area is completed with a double-click or `Enter`. Volume is calculated from the selected elements.
  Snapping to points, edges and faces is available; results are shown in m, m², ° and m³ in Turkish number format.
- **Visibility:** hide/isolate/show all work on the selection. X-Ray makes unselected elements 12% opaque.
  The properties panel shows the IFC class, storey, GlobalId and copyable property values.
  On phones the panel opens under the model when an element is tapped: its name, then **Ölçüler** (volume, area, axis
  length, box), then the property groups; clearing the selection gives the model the whole screen again.

**Markups** (✎ Markups in the floating bar, ⋯ More on phones): pins on model elements and drawings (pen, arrow, revision cloud,
rectangle, text) over the current view, saved with the viewpoint, listed beside the viewer, carried over to newer versions by
GlobalId and turned into issues. See [Model markup](MODEL_MARKUP.md).

Sections and measurements are saved to issue viewpoints and model set views. They are restored when the view opens; if the saved
view has none, the current sections and measurements are cleared. Section planes are stored in scene coordinates, measurements as
points/values (for volume, a GUID list/value); this is compatible with older records.

**Curves.** Circles and arcs in IFC are split into straight segments during conversion (web-ifc `CIRCLE_SEGMENTS`).
**48 segments** are used per full circle; the chord sags inward by at most 0.25% of the radius (≈ 9 mm at r = 4 m).
Until 24.10.2026 the web-ifc default was 12: round canopies, kiosks and similar structures looked like angular
polygons, and elements behind them that Revit had already segmented (e.g. a red frame) stuck out through the middle of the
straight segments. A model converted before that date is reconverted in the background the first time it is opened; meanwhile
the old version stays open and the new one arrives on the next opening (if the conversion fails, the old version stays and it is
not retried). The value is changed on the server with `CDE_IFC_CIRCLE_SEGMENTS` (12–128);
the triangle count of curved elements is proportional to it (≈ 4× at 48 compared with 12).

**Colours.** An element takes the colour of the style on its geometry, or of the material linked to it (single material,
layer set, constituent set). An element with neither, which the converter used to leave white and the viewer showed grey,
takes the colour of its type's material, else a colour for its class (walls, slabs, roofs, glazing, doors, furniture,
pipes and ducts…). Revit models converted by rvt-rs are mostly like that: their colours sit on family type materials,
not on the geometry. Models converted before 21.11.2026 are reconverted the same way the first time they are opened.

**Conversion speed and the viewer file (12.2026).** Measured on a 391 MB IFC from a 71 MB Revit model (Apple M3; the live
server's e2 CPU is about 1.5× slower): the IFC → viewer step went from 220–275 s to ~80 s.
- Shape fingerprints for version comparison are hashed from the entity text in the file (format 2), not read through
  web-ifc's GetLine, which built an object for each of the model's 34 million coordinates (~75 s → a few seconds).
  Indexes with format 1 lose the shape comparison until rebuilt: a version comparison rebuilds such an index once, when it
  is opened (the existing lazy rebuild); nothing is reconverted at start-up.
- Quantities (volume, area, box, axis length) are measured from the meshes the viewer conversion tessellates anyway, not from
  a second tessellation; the numbers are the same (a test compares them on every IFC fixture; the 391 MB model gave
  identical `meshQ` and `measure`). Axis lengths no longer read mesh items through GetLine (~55 s of the old step).
- Element index and viewer file run in two threads when memory allows (server.md, `CDE_CONVERSION_*`).
- The viewer file is stored as raw Fragments compressed once with brotli (29.3 MB deflated → 12.1 MB) and sent as is with
  `Content-Encoding: br`; the browser no longer inflates it (reading 1.6 s → 0.7 s). Files stored before stay as they are
  and are compressed on the fly when sent.

IFC viewer limitations:

- Section fill depends on the Fragments `getSection` result; if unsupported only lines remain, and on error only the cut.
- With several unaligned models, the section line of the second model may be offset.
- PNG snapshots include measurement lines drawn on the canvas, but not the HTML measurement labels.
- Storeys without an elevation cannot be selected in Plan mode; the IFC elevation unit is guessed as metres/millimetres from the model height.
- Walk collision uses a single forward ray; it may miss grazing contact at wide angles and the top of low doors.
- On phones the section plane relies on a double tap. Volume may be approximate for non-closed geometry.

### Viewer features

- **Word (docx):** page size and margins, headers/footers, tables, images, footnotes, embedded fonts.
  A right tab that docx-preview draws a few points too wide (letterheads: logo · title · tab · logo) is narrowed
  until the logo after it is back on its line (`office/docx-tabs.ts`).
  Zoom (−/+, percent), **Fit** (window width), page count, **Search in document** (Ctrl+F; insensitive to Turkish İ/ı,
  all matches highlighted, navigate with Enter/↑↓). On phones the page opens fitted to the screen.
- **OpenDocument text (odt):** a small reader of our own (`apps/web/src/viewers/office/odf.ts`).
  Bold/italic/underline/colour, links (http/https/mailto only), lists, tables (merged cells), embedded images.
  Not the page layout but a "Simple View". Search and zoom are the same.
- **Presentation (pptx):** thumbnail strip, next/previous, arrow keys (←/→, PageUp/PageDown, Home/End), **Presentation Mode** (F; exit with Esc),
  speaker notes (from the text preview on the server; no converter needed). Slides are drawn in the browser: text formatting,
  bullets, images, shapes, groups, tables, charts, backgrounds and theme colours. If the converter's PDF exists it is
  shown first (exact); switch with "Browser View". "Mark Up" opens the PDF with the markup tools.
- **Spreadsheet:** sheet tabs, hidden sheets dimmed, frozen header row/column, "Freeze First Row", column widths,
  merged cells, Turkish numbers/dates (1.234,50 · 15.03.2026 · also the dd.mm.yyyy format), search in sheet, full value of the selected cell.
  Rows and columns are virtualised: 50 000+ rows scroll smoothly. Formulas are not calculated; the last value stored in the file is shown.
  Reading is done on the server with SheetJS; LibreOffice is not needed.
- **DWG/DXF:** pan/zoom, **Fit** (the main body of the drawing; distant stray objects excluded) and **Show All**,
  layer list (search, on/off, **Turn All On / Turn All Off**; every layer with its state and colour: **frozen** and **off**
  layers are hidden when the drawing opens, as in AutoCAD, and **Show Frozen and Off Layers** or their own tick shows them;
  **locked** layers are shown and marked. dxf-viewer on its own drops frozen layers and draws off layers, so both the server's
  scene and the browser's DXF worker build every layer and carry the states read from the LAYER table, `@sitekeep/shared`
  `cad-layers.ts`; Fit covers the shown layers; `?layer=NAME` opens with only that layer on, used by the
  [version comparison](DOCUMENT_COMPARISON.md#drawings-and-models-dwg-dxf-ifc)), "Model Space Only", dark/light background, measurement tools
  and **Info** (below: "DWG/DXF measurement and inspection"). Noto Sans is embedded for Turkish characters. A separately loaded
  lazy chunk; parsing happens in a web worker. For old DXF files the code page (`$DWGCODEPAGE`, e.g. ANSI_1254) is read on the server.
  The server prepares the **2D scene** of each drawing once; if it is ready the browser opens it without parsing the DXF at all
  (see [Large drawings: 2D scene](#large-drawings-2d-scene)). Civil 3D drawings and unreadable DWGs are explained with a card instead of an empty canvas.
- **Image:** zoom with the wheel/two fingers, pan by dragging, Fit, 1:1.
- **E-mail:** the HTML body is not executed; it is converted to plain text.

### Markup and issue counts in the Documents list (#355)

The Documents list has two columns in the column chooser's Relations group, on by default: **Markups** (the markups on the
file's current version the user sees) and **Issues** (open / total issues linked to that version or to those markups), each an icon
and a number; the tooltip gives the details, including how many of the markups are the reader's own drafts. The Excel export
carries both (the markup count as a number, the issues as "open / total"). The same
rule as the PDF viewer: a draft counts only for its author, a markup made inside a review only once it is released to the file,
and only files the user may see are counted. Clicking a number opens the file in its viewer. The numbers come from one request per
folder (`GET /projects/:pid/folders/:fid/markup-counts`, one SQL statement over `files_folder_idx`, `file_markups_version_idx` and
`issue_links_target_idx`), loaded only while one of the columns is on, so the folder listing itself is not slower. Reports: the
`markups` dataset and the count fields of `files` ([Reports](REPORTS.md)).

### Print / Save as PDF

The Word, ODT, presentation and spreadsheet views have a **Print / PDF** button. The browser's print dialog opens;
choose "Save as PDF". The application is hidden and only the document is printed.

- Word: each page on its own sheet of paper, in the document's own page size (A4; landscape sections landscape).
- ODT: A4, 20 mm margins.
- Presentation: one slide per page, in the slide size (16:9 or 4:3). Charts are printed once they have finished drawing.
  If the converter's PDF is open, that PDF opens in a new tab and is printed from there.
- Spreadsheet: "This Sheet" or "All Sheets"; A4, narrow tables portrait, wide tables landscape and scaled to the page width.
  Each sheet starts on a new sheet of paper. At most 5 000 rows per sheet.

The dialog states clearly that the page layout is **approximate**. For an exact PDF the administrator can enable a converter on the server.

### DWG/DXF measurement and inspection

Code: `apps/web/src/viewers/cad/` (UI `CadMeasure.tsx`; pure TS modules `geometry.ts`, `units.ts`, `measure.ts`,
`snap-index.ts`, `scene-geometry.ts`, `bounds.ts`, `cad-phone.ts`). Tests: `apps/web/test/cad-*.test.ts` (synthetic data).

- **Tools** (one active): **Length** (two points, with ΔX/ΔY), **Chain Length** (multi-segment; ends with a double-click, Enter or
  **Finish**), **Area** (polygon: area + perimeter), **Angle** (arm end → vertex → arm end, 0–180°), **Coordinate** (real
  drawing coordinate) and **Info** (layer and type of the line nearest to the click: Line, Polyline, Arc, Circle, Point).
  Esc cancels the measurement being drawn first, then the tool; Backspace deletes the last point. Dragging pans even while measuring.
- **Results list:** top right (bottom on phones); each row can be deleted, **Clear Measurements**, **Copy to Clipboard** (plain text; also works
  on http addresses without the Clipboard API). Measurements are kept in real drawing coordinates; they survive reloading with
  "Model Space Only". If the user has markup permission in the folder, **Add To Take-off** on Length, Chain Length and Area rows
  saves the measurement to the 2D quantity take-off (metraj) in drawing units ([2D Take-off](2D_TAKEOFF.md)).
- **Coordinates:** for precision, dxf-viewer shifts the geometry to an origin; this point is added back to the displayed
  coordinate (UTM-like values such as 423000 / 4550700 appear correctly). Length and area are not affected by the shift; area is
  calculated relative to the first vertex to avoid precision loss at large coordinates. In the 2D scene prepared by the server, the
  origin is the centre of the drawing's robust body (`robustBounds`, `packages/shared/src/cad-bounds.ts`); a stray object at 0,0
  cannot reduce UTM geometry to float32 resolution (≈ 0.5 m).
- **Snap** (on/off, remembered in the browser): **Endpoint**, **Midpoint**, **Centre** (circle/arc), **Nearest** (nearest point
  on a line); a small marker and its name appear at the cursor. The source is the loaded scene itself (vertex/index buffers per
  batch, block instances with their transforms), not the DXF; it works whoever produced the scene. Because circles and arcs are
  segmented in the scene, they are recognised again from runs of equal-length segments turning by a constant angle (centre + arc
  midpoint; inner vertices do not count as endpoints). The index is built when a tool is first opened: a uniform grid for world
  geometry, and for each block geometry a local grid + a grid of instance boxes. 600 000 segments: build < 1 s, queries under a
  millisecond. Hidden layers are not snapped to. On phones the touch tolerance is wider.
- **Units:** `$INSUNITS` / `$MEASUREMENT` come from the server's drawing check (the `meta.cad` field of the `dxf` preview; no extra
  download); for older previews without this field they are read from the DXF header (only the start of the file is streamed, so a large file is not downloaded twice).
  The display default is metres, in Turkish format ("12,34 m", "56,70 m²", "45,0°"); the **Display Unit** selection offers mm / cm / m. The "Drawing Unit:
  mm" label shows the detected unit; if the file has no unit, metres are assumed and stated, and this can be changed manually
  with the **Drawing Unit** selection (mm, cm, m, inch, foot).
- **Fit:** robust bounds from the vertices in the scene (`bounds.ts`). On each axis the sorted values are split into clusters at
  gaps wider than 1% of the range; the cluster with the most points is the core. The core grows into a neighbouring cluster if the
  gap is at most twice the size of the larger of the two. X and Y are repeated in turn on the remaining points until nothing changes. This way
  paper space (layout) at 0,0, mirrored blocks at −y and the odd object at absurd coordinates do not shrink a UTM drawing to a dot;
  separate elevations, sections, the legend and the title block (antet) on the same drawing sheet (pafta) stay together. A cluster
  group that is left out is not cut if its weight is close to the core's (two equal drawings). The first opening also uses this view. **Show All** shows the real full bounds.
- **Background:** dark/light; colour 7 (white/black) is visible on both (colour corrected for the background). Measurement layer colours are also
  chosen according to the background.
- **Phone (≤ 700px):** Fit and Layers stay in the bar; Show All, the tools, Snap, Background, Model Space Only,
  Copy to Clipboard and Clear move to the "⋯ More" menu. Measuring is done by tapping; a double tap or **Finish** ends a chain.
- **Not done:** no *drawing sheets* (layout tabs): separating paper space objects by layout would require changing the upload path (scene
  generation) or dxf-viewer. No *Save as Issue*: the file preview page has no way yet to create an issue or
  markup from the view. No object counts in layers: they cannot be read cheaply from the scene.

## Large drawings: 2D scene

A large DWG can turn into a DXF of more than 150 MB with LibreDWG (hundreds of thousands of LINEs inside blocks). Parsing this text in
the browser is slow, needs gigabytes of memory and does not work at all on phones. So the server does the work that dxf-viewer
does in the browser **once** itself and stores the result:

1. **DXF** (`dxf` preview): DWG → DXF (LibreDWG) or the uploaded DXF. Then **repair** and the **drawing check** (below).
2. **2D scene** (`scene` preview): queued automatically once the DXF is ready. A worker thread
   (`apps/server/src/previews/scene-worker.ts`) reads the DXF with dxf-viewer's own parser and builds the `DxfScene`
   with the same fonts as the browser (Noto Sans latin + latin-ext). The result is a single binary file, gzipped,
   stored next to the other previews (`projects/<project>/previews/`); it is tied to the version, so a new version means a new scene.
   No database migration is needed (`version_previews` row, `kind = "scene"`). For drawings converted earlier, the scene is queued on first opening.
3. **Browser** (`apps/web/src/viewers/cad/scene-loader.ts`): if the scene is ready, a fake worker is passed to dxf-viewer's
   `workerFactory` option. This worker answers DxfWorker's message protocol (LOAD → PROGRESS → LOAD response, DESTROY) with the
   downloaded scene. The viewer receives exactly the scene object it would have built itself; dxf-viewer is neither patched nor forked.
   Tools such as measurement and snapping read the same scene.

**Scene file** (`7DSCENE1`): 8-byte magic word, 4-byte JSON length, JSON (format version; drawing header:
`$INSUNITS`, `$MEASUREMENT`, `$EXTMIN/$EXTMAX`, `$ACADVER`; scene: batches, coloured layers with their states
(`frozen`, `off`, `locked`; format 2 builds frozen layers too, and scenes of an older format are built again when opened), origin, bounds;
buffer locations), then the 8-byte-aligned `vertices` (Float32), `indices` (Uint16), `transforms` (Float32) buffers.
The buffers are written **byte-shuffled** (first all first bytes, then all second bytes…); this way gzip compresses floating-point
data roughly twice as well. The browser decompresses gzip natively (`Content-Encoding: gzip`) and reverses the shuffle.

**Origin:** dxf-viewer takes the first vertex it encounters as the origin; if there is a stray object at 0,0, geometry with UTM
coordinates drops to ≈ 0.25–0.5 m resolution in float32. Before building the scene, the server computes robust bounds
(`robustBounds`, the function Fit uses) from the vertex/centre/insertion points of top-level objects and places the origin at the
centre of that box (in a 2.1 MB survey drawing sheet, x ≈ 389 500, y ≈ 4 546 415 instead of 0,0).

**Model Space Only:** if the drawing contains paper space objects, the server builds a second scene too (`?space=model`); otherwise
both views are the same and a single scene is used.

**What the viewer does** (`apps/web/src/viewers/cad/CadGate.tsx`):

| State | Shown |
|---|---|
| Scene ready | The scene is downloaded ("Downloading …%"); the DXF is not parsed. |
| Scene in preparation, DXF ≤ 60 MB | The DXF is parsed in the browser as before (not reloaded when the scene is finished). |
| Scene in preparation, DXF > 60 MB, computer | "Preparing: Reading the drawing / Building the scene / Packing…" card; **Open Raw DXF** opens it without waiting. |
| Scene in preparation, DXF > 60 MB, phone | Same card, no button to open the DXF; it opens automatically when the scene is finished. |
| Scene could not be built, DXF > 60 MB, phone | "Too large to open on a phone" card, **Try Again**, **Download**. |
| Civil 3D | "Civil 3D Drawing" card: "This drawing contains Civil 3D objects (alignments, corridors, surfaces). The open-source converter cannot read these objects. Save it in Civil 3D with 'Export to AutoCAD' (EXPORTTOAUTOCAD) and upload it again; for a 3D model, export it as IFC 4.3." Below it the counts of objects, Civil 3D classes and converter errors, **Download**. |
| No objects (conversion failed) | "Drawing Could Not Be Read" card. |
| Partial conversion | The drawing opens; a small warning in the corner ("… could not read some objects (N errors)" or "Civil 3D objects cannot be shown"). |

**Drawing check** (`cadCheck`, the `meta.cad` field of the `dxf` preview): the `ERROR` lines written by dwg2dxf (counted over the whole
stderr), the `AECC_*` classes in the DXF's CLASSES section, object counts in the ENTITIES section (model + paper) and inside
blocks, `$INSUNITS` and `$EXTMIN/$EXTMAX`. AECC class present and at most 5 objects → `civil3d`; no objects at all →
`empty`; objects present but 100 or more converter errors **about drawing entities** (a few dozen harmless errors are normal) or an AECC class → `partial`; otherwise `ok`.
Only error lines that name a drawing entity type (`MTEXT`, `INSERT`, `DIMENSION_LINEAR`, …; `isEntityErrorLine` in `converters.ts`)
count (`converterEntityErrors`); errors on dictionaries, XRECORDs and dynamic-block parameters lose nothing that is drawn (#216: rebar
sheets with 382–2 798 such lines had every entity). The total stays in `converterErrors` (Civil 3D card). No scene is built for `civil3d` and `empty`.

**Repair** (`DxfPairRepair`, `repairDxfFile`): the DXF is read line by line as a stream (latin1; bytes stay unchanged). If a line that should be a group
code is not an integer, or is an integer but the following value does not match that code's type (text where a number is
expected), the line is a continuation of the previous value: in MTEXT text (codes 1 and 3) it is appended with `\P` (paragraph), elsewhere with a space.
The number of joined lines is in `meta.repairs`. Fast path: if the check (which already reads every DXF line by line) finds all code lines to be
integers, the repair does not run at all; an uploaded DXF is stored as is (`original: true`), a converted DXF without being rewritten.
Both the raw DXF path and the 2D scene work from the repaired DXF. Measured on LibreDWG 0.13 output: 107 joins in a 12 MB DXF, 1 in 17 MB, 98 in
171 MB; after repair all three are read by dxf-viewer's parser, and the objects counted by the parser match those of the 0.14 output
(10 179 / 21 084 / 541 top-level, 20 509 / 2 892 / 581 825 inside blocks). 0.14 output needs no repair.

**Why not That Open Fragments?** Fragments is a format made for **3D BIM meshes** from IFC (meshes, element IDs, properties);
the IFC viewer uses it. A 2D drawing has no meshes: it has lines, text triangles, block instances and
layer colours. Their natural format is dxf-viewer's own scene. The 2D scene is the 2D counterpart of Fragments:
a derivative produced once on the server, tied to the version, compressed and loaded directly.

**Measurements** (ARM laptop, Node 24, worker thread; LibreDWG 0.14 output; real project drawings were measured locally only):

| DWG | DXF | Check (no repair needed) | Parse | Scene build | Packing + gzip | Scene (raw → gzip) | Model only |
|---|---|---|---|---|---|---|---|
| 22.6 MB, AC1021 (≈ 580 000 LINEs inside blocks) | 173 MB | 3.1 s | 4.5 s | 1.6 s | 2.3 s (two scenes) | 34.2 → 17.2 MB | 29.2 → 15.1 MB |
| 2.1 MB, AC1027 (UTM, metres) | 17.4 MB | 0.2 s | 0.3 s | 0.4 s | 0.6 s (two scenes) | 32.9 → 11.3 MB | 2.2 → 0.9 MB |
| 1.6 MB, AC1032 | 12.1 MB | 0.1 s | 0.3 s | 0.5 s | 0.2 s | 9.6 → 4.2 MB | — (no paper space) |
| 6.4 MB Civil 3D, AC1024 | 0.15 MB, ENTITIES empty | < 0.1 s | — | — | — | Civil 3D card | — |

DWG → DXF (dwg2dxf) is separate from these: ≈ 17 s for the largest drawing. If the check finds a non-integer line among the code lines,
repair runs (LibreDWG 0.13 output: + 5.3 s for 171 MB, + 0.3–0.5 s for 12–17 MB); 0.14 output does not need it. The browser downloads 17 MB instead of 173 MB of text and parses
nothing. The DXF itself would be ≈ 14 MB with gzip, but parsing it in the browser takes seconds and gigabytes of memory.
Without byte shuffling, the scene of the same 2.1 MB drawing was 21.0 MB with gzip (now 11.3 MB). Because the scene carries text as
triangles, it can be larger than the DXF for text-heavy drawings.

## File thumbnails

Models and drawings get a small picture of their own (480 × 360 WebP), shown on file cards: the share dialog's
previews and the file drawer. PDFs, office files and images need none (the browser draws their first page or the
image); drawing sheets have their own page thumbnails (SHEETS.md). The server has no GPU, so both are drawn on the CPU,
in a worker thread (`apps/server/src/previews/thumb-worker.ts`), as a job of their own in the bulk lane
(`file_thumbnail`, `apps/server/src/previews/file-thumbnails.ts`):

- **Model** (IFC, and Revit and the other formats modules convert to IFC): queued once the conversion has finished
  (the element index listener), never as part of it; a conversion is not slower and cannot fail because of it. The
  IFC (the file, or the IFC kept from the module's conversion) is read once more with web-ifc (coarse curves,
  coordinates moved to the origin), its meshes are streamed and drawn by a small z-buffer rasteriser: a view from
  the south-east above, the elements' own colours with two-sided shading, outlines at the silhouette, creases and
  between elements, 2× supersampled, transparent background. Framing uses the robust extents of the elements
  (a stray element far away does not shrink the building to a dot). Past 1.5 million triangles the smallest
  elements are left out. Measured on Snowdon Towers (architectural, 310 MB IFC): 5.5 s, 1.3 GB peak memory, one core.
  It runs only when the server has the memory free (Linux `MemAvailable` ≥ 1 GB + about 3 × the IFC size); otherwise it
  waits ten minutes and tries again, six times at most. Models over `CDE_MODEL_THUMB_MAX_MB` get none.
- **Drawing** (DWG, DXF): queued once its 2D scene was built (a new scene draws it again), from the scene itself: model
  space when the drawing has layouts too (the model-space-only scene), otherwise the whole scene; frozen and off layers
  hidden; colours corrected for a white sheet as the viewer does; framed on the robust extents. Cheap: no DXF is parsed.
- **Page, image** (only for the page behind an external link, DOCUMENT_SHARING.md#thumbnails, where the browser may
  not get the file): a PDF's first page (an office file's PDF once the converter made it) drawn whole with pdf.js on a
  light grey card, or an image (PNG, JPEG, GIF, WebP, BMP) scaled to cover the card. Its size is read from the header
  first: over 50 MP it is not decoded. Made lazily when that page asks; never backfilled. Not over 200 MB (PDF) or
  40 MB (image).

Why not a snapshot from the browser the first time someone opens the model? It would depend on someone opening it
(the person sharing it often has not), on that person's graphics card, and the server would have to accept pictures
from any viewer of the file. Drawing on the server makes every model's picture the same way, without anyone opening it.

**Existing files.** Versions stored before thumbnails get theirs without a new conversion:

- lazily: the first time a card asks (`GET …/thumbnail` answers 202 and queues it; a drawing without a scene gets
  its scene queued first);
- at start-up, in the background tier of the bulk lane: every current drawing version with a 2D scene, and up to
  `CDE_MODEL_THUMB_BACKFILL` current model versions (newest first) per start.

A thumbnail that fails is not retried on its own: the card keeps the file type tag. Stored in `version_previews`
(kind `thumb`, not listed among the viewer previews) with its size and timing in `meta.fileThumb`; purging the file
removes it with the other previews. Watermarked security classes get no picture.

## Rebar sheets: rewrite for the viewer (#216)

dxf-viewer draws a fixed set of entity types. The `dxf` preview step (`preview-worker.ts` → `normalizeDxfFile`, logic in
`packages/shared/src/viewers/dxf-normalize.ts`) rewrites the DXF once into types it draws, so the prebuilt scene and the
DXF parsed in the browser show the same thing and the viewer stays plain dxf-viewer:

| In the drawing | Shown as |
|---|---|
| LEADER | Polyline + closed filled arrowhead (size from the dimension style, `DIMASZ × DIMSCALE`, with the leader's own overrides); its note is its own MTEXT |
| MULTILEADER | Polyline per leader line with landing (dogleg), arrowheads (hidden when the last segment is shorter than twice the arrow, as AutoCAD), MTEXT content, text underline styles; block content as the block with its attribute values |
| WIPEOUT | Solid fill in a marker colour; the viewer paints it in the background colour (also after switching the background) and draws it after the layers it covers: a layer whose entities overlapping a wipeout were mostly drawn before it goes under the wipeouts (`wipeoutBelow`), everything else over it. Blocks with a wipeout (position bubbles) count as wipeouts where they are inserted |
| IMAGE, OLE2FRAME | Frame with a diagonal and the file name (`[logo.png]`, `[OLE]`) at the right extents |
| HELIX | SPLINE (its own spline data) |
| ARC_DIMENSION, ACAD_TABLE | Insert of their anonymous block (`*D…`, `*T…`) when the DXF has it |
| Paper-space layouts | Each layout with something on it becomes one block insert on its own layer `SK$LAYOUT$n` (placed near the model so float32 coordinates stay precise); VIEWPORTs are listed in `meta.cad.normalize.layouts` and drawn as frames on their own layer |

The viewer's **Görünüm / View** picker lists Model and the layouts (it replaces "Model Space Only" for these drawings). A
layout is drawn as the model once per viewport — scale `paper height / view height`, view twist, view centre — clipped to the
viewport rectangle (scissor test), then the layout's own entities (title block, notes, bending tables) on top. Layer
switches apply inside the viewports. Measuring is for the model view. Markups work on layouts too: each layout has its
own markups (stored as page n + 2 of the version, in the layout's sheet coordinates; the model is page 1), shown only on that
layout. The markup tools are the PDF viewer's: pen, highlighter, rectangle, cloud, arrow, text, stamp (Onaylandı, Reddedildi …
with who stamped it and when) and the issue pin. The `meta.cad.normalize` field records the rewrite
version and what was converted; DXF previews made before it (or with an older version) are built again when the drawing is
opened, and the scene follows.

## AI hook

- Preview jobs write the file's text to the `version_texts` table (at most 200 000 characters per version; PDF pages separated by a form feed).
- For office files this job is the `text` preview: the text of docx/docm/dotx, pptx/pptm/ppsx (slides + notes), odt/ott/odp
  is read from the XML parts. **No converter needed.** Notes are also written to the preview's `meta.notes` field (slide viewer).
- Project search (`GET /projects/:pid/search?q=`) also searches the **content** of the current version. The result returns a short clean `snippet` and, for a PDF, its `page` ([document search](DOCUMENT_SEARCH.md)).
- The `cde_search_files` tool of the "Ask" assistant uses the same search; it sees the matching part in the `match` field.
- Text of legacy binary formats (.doc, .ppt, .rtf) is read from the PDF, and only if a converter exists.
- Test: `apps/server/test/viewers.test.ts` → "works without any converter…" (docx/pptx/odt search and notes without a converter).

## Components and licences

| Component | Version | Licence | Where | Note |
|---|---|---|---|---|
| docx-preview | 0.4.1 | Apache-2.0 | web (lazy) | Word viewer. Embedded HTML (altChunk) disabled; `javascript:` links are removed. |
| @aiden0z/pptx-renderer | 1.3.0 | Apache-2.0 | web (lazy) | PowerPoint viewer. Used unmodified. Contains an unmodified `mtx-decompressor` (MPL-2.0, file-based; decompresses embedded fonts); the licence text is in the package. |
| Apache ECharts (+ ZRender) | 6.1 | Apache-2.0 (ZRender: BSD-3-Clause) | web (lazy) | Chart rendering for pptx-renderer. |
| JSZip | 3.10.1 | MIT (choice of MIT or GPL-3.0; MIT chosen) | web (lazy) | Reading docx/odt/pptx ZIPs. Already present (@thatopen). |
| SheetJS Community Edition (`xlsx`) | 0.20.3 | Apache-2.0 | server | `xlsx` 0.18.5 on npm is old and has known vulnerabilities. The official package is installed from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (this address is in package-lock). |
| dxf-viewer | 1.0.49 | MPL-2.0 | web (lazy) | Used unmodified. MPL is file-based; it does not affect our own code. |
| That Open Components (`@thatopen/components`, `@thatopen/components-front`, `@thatopen/fragments`) | 3.6 | MIT | web, server | Model viewer and IFC conversion. The That Open text on the canvas is turned off with the official `showLogo = false` setting; attribution is in My Account → About and in the viewer's Shortcuts dialog: "The viewer runs on That Open Company's open source components (MIT)." |
| three.js | 0.186 | MIT | web | Already present (IFC). |
| opentype.js | 1.3.x | MIT | web | dxf-viewer dependency. |
| Noto Sans (`@fontsource/noto-sans`) | 5.x | OFL-1.1 | web | latin + latin-ext WOFF; DXF text. |
| pdf.js (`pdfjs-dist`) | 6.3 | Apache-2.0 | web | Already present; the slide viewer uses it too. |
| ONLYOFFICE Docs / Collabora Online / Gotenberg | — | AGPL-3.0 / MPL-2.0 / MIT | separate service, **optional** | Converter add-on (compose profile). See OFFICE_INTEGRATION.md. Not needed for viewing. |
| LibreOffice (soffice) | 7.x+ | MPL-2.0 | server, separate process, **optional** | Last-resort local converter; not in the Docker image. Not needed for viewing. |
| LibreDWG `dwg2dxf` | 0.14 | GPL-3.0-or-later | server, separate process | See the note below. 0.14 or later required. Default DWG reader. |
| acadrust (in `sitekeep-dwg`, tools/dwg-acadrust) | 0.6.8 | MPL-2.0 (crates it uses: MIT / Apache-2.0 / Zlib / BSD, listed in THIRD_PARTY_NOTICES.md) | server, separate process, **opt-in** (`CDE_DWG_CONVERTER`) | See "DWG readers" below. Our CLI is AGPL-3.0 like SiteKeep; MPL-2.0 is file-level copyleft, acadrust's files are used unmodified (source: the crate on crates.io), licence text `/usr/share/sitekeep/ACADRUST-LICENSE`. Open CAD Studio (GPL-3.0, the application built on it) is **not** used or linked. |

**LibreDWG (GPL) note:** dwg2dxf is a separate program. The server only calls it from the command line
(file in, DXF out); it is not linked as a library. This is an "aggregate"; the SiteKeep code does not become GPL.
Because the Docker image contains the dwg2dxf binary, access to the LibreDWG source must be provided as the GPL requires when the
image is given to a customer: the version in the image is `LIBREDWG_VERSION` (default 0.14), the source is at `https://ftp.gnu.org/gnu/libredwg/`.

**LibreDWG 0.14 or later is required.** 0.13 writes MTEXT/TEXT/attribute values (those with font codes) split across
line breaks; the DXF's code/value line pairs shift and the browser stops with a "Cannot parse group code" error.
The server passes every DXF through a **repair pass** (see the 2D scene section); 0.13 output opens too, but the split text
is joined and 0.13 does not read some objects in some drawings that 0.14 reads. For every conversion that needs repair the server
writes a log note; if `dwg2dxf --version` reports a version number, it also writes a warning on the first conversion for versions older than 0.14 (some builds
print only a git ID; for those only the repair note appears).
sitekeep-dwg can be left out with `--build-arg WITH_ACADRUST=0`. If LibreDWG is not wanted, use `--build-arg WITH_LIBREDWG=0`; DWGs then stay in the "no preview tool" state, while DXFs open.

### DWG readers (#216)

`CDE_DWG_CONVERTER` picks the program that turns a DWG into the DXF the viewer shows: `libredwg` (default, dwg2dxf),
`acadrust` (`sitekeep-dwg`, built in the image's `acadrust` stage from `tools/dwg-acadrust`) or `auto` (sitekeep-dwg,
and LibreDWG for a drawing it cannot read). Both run as separate processes, one conversion at a time; sitekeep-dwg prints
a JSON summary whose skipped records count as entity errors for the partial-conversion warning.

Comparison on public drawings (no customer files; ACadSharp's AutoCAD samples, MIT, with the AutoCAD-saved DXF as the
truth; LibreDWG's own test drawings; our `rebar-sheet.dwg`). Entities in ENTITIES + BLOCKS; macOS arm64, single run:

| Drawing | Truth | LibreDWG 0.14 | acadrust 0.6.8 |
|---|---|---|---|
| sample_AC1014 (R14) | — | 338; no ACAD_TABLE, MULTILEADER, WIPEOUT, MESH; 131 error lines; 0.59 s / 9 MB | 361; 1.98 s / 28 MB |
| sample_AC1015 (R2000) | 361 | 359 (2 ATTRIB missing); 0.15 s / 9 MB | 361; 0.05 s / 27 MB |
| sample_AC1018 (R2004) | 361 | **0** (empty DXF, 93 error lines); 0.36 s | 361; 0.12 s / 28 MB |
| sample_AC1021 … AC1032 (R2007–R2018) | 361 each | 361 each; 0.3–0.6 s / 9–11 MB | 361 each; 0.05–0.36 s / 21–24 MB |
| 10 dynamic-block samples (visibility, lookup, flip …) | as AutoCAD | same | same |
| LibreDWG Dynblocks (47 174 entities) | — | 47 174; 0.69 s / 61 MB | 47 174; 0.42 s / 73 MB |
| rebar-sheet.dwg (HELIX, MULTILEADER, ARC_DIMENSION, WIPEOUT, IMAGE, 2 layouts) | 56 | all kept | all kept |

acadrust read every sample completely and never lost an entity type; LibreDWG lost whole drawings or entity types on
the R14–R2004 samples and matched from R2007 on. acadrust uses 2–5 × the memory (still tens of MB) and is usually faster.
On the rebar sheets of #216 (customer drawings, not public) Open CAD Studio — on the same acadrust — kept HELIX, ACAD_TABLE and the dynamic
blocks that LibreDWG drops. The default stays LibreDWG until sitekeep-dwg has been tried on the 20 rebar sheets and
larger drawings: acadrust is young (0.6.x, one maintainer), so the version is pinned and `auto` keeps LibreDWG as the
fallback. Recommended next step: `CDE_DWG_CONVERTER=auto` on the live server after that trial.

**Not chosen (presentations):** `pptx-preview` says ISC on npm, but its source code is not open; the author's terms forbid
publishing the source, so it is not open source. `@jvmr/pptx-to-html` (MIT) was tried: it uses a single text style per text
box (one bold/coloured bullet colours the whole box). PPTXjs and pptx2html are old and depend on jQuery.

**Not chosen (DWG):** `@mlightcad/libredwg-web` (a WASM build of LibreDWG) would add GPL code to the browser bundle;
it was not chosen to keep the web bundle free of GPL. Commercial DWG SDKs (ODA etc.) are not open source.

## BIM viewer 0.13 and cached IFC models

The viewer uses Components 3.6.1, Components Front 3.6.2 and Fragments 3.6.2.
The server uses the same Fragments version. The web build copies the worker from
the installed viewer. Deploy those assets together and refresh any cached copy
of the worker when upgrading. Existing 3.4.8 files have browser regression coverage.
If an older fragment cannot be read, regenerate it from its source IFC.

The default renderer remains WebGL for canvas snapshots, clipping and measurement
labels. The existing X-ray tool provides transparency for the surrounding model.
The scan viewer keeps its LAS path. This upgrade does not enable a second renderer
or add a new point-cloud format.

## BIM viewer 0.14: Revit views

A Revit model converted by Connect 0.15.0 (rvt-rs `0.27.0+sitekeep.3`) opens in the 3D view chosen in Revit: the
first 3D view of its Publish Settings, else its Starting View if that is 3D, else `{3D}`. The view's hidden elements
and categories turned off are hidden; its camera is taken when one model is open and the address places no camera
(issue, viewpoint, saved view, model set, clash, comparison, selection). The visibility panel shows a "Revit views"
picker (published views first, then the others, and "All elements"; one per model when several are open). The list
comes from `GET /projects/:pid/versions/:vid/views` (`apps/web/src/features/coordination/components/useRevitViews.ts`);
versions without one (IFC uploads, Revit models converted before) show every element and no picker. Phase filter,
parameter filters and section box are not applied (details).

## Installation

### Office → PDF converter

Nothing needs to be installed for viewing. The converter is an **optional** add-on: for a PDF with the exact page layout
("Open in Page Layout (PDF)", markup) and previews of legacy .doc/.rtf/.ppt/.pps/.odp files.
The administrator chooses it under **Administration → Office Integration**. Details: [docs/features/OFFICE_INTEGRATION.md](OFFICE_INTEGRATION.md).
If a converter is selected, the PDF of uploaded office files is made automatically; the "Open in Page Layout (PDF)" button then appears.

| Option | How it is called | Note |
|---|---|---|
| Automatic (default) | The editor's server if an editor is configured, otherwise soffice on this server | If neither exists, no PDF is made; files still open in the browser. |
| ONLYOFFICE | ConvertService API, JWT | ONLYOFFICE downloads the file from the CDE via a single-use address. |
| Collabora | `POST /cool/convert-to/pdf` | The CDE server must be allowed with `net.post_allow`. |
| Gotenberg | `POST /forms/libreoffice/convert` | Only converts. MIT licensed. |
| Local soffice | `soffice --headless --convert-to pdf` | Last resort; only if installed on the server. |

- The Docker image has **no LibreOffice**. For conversion, enable one of the compose profiles
  (`--profile onlyoffice`, `--profile collabora` or `--profile gotenberg`).
- Without a converter the PDF is not queued; docx/odt/pptx/xlsx open in the browser. If the converter is unreachable the PDF becomes
  `failed`/`unavailable`; after the administrator connects one, "Open in Page Layout (PDF)" or **Retry PDF** is enough.
- Text search does not depend on the converter: docx/pptx/odt text and presentation notes are read from XML.
- Timeout, maximum file size, number of concurrent conversions and retries are set on the administration page.

### Docker

`docker compose build` only adds LibreDWG to the image (DWG → DXF).

- `--build-arg WITH_LIBREDWG=0`: without LibreDWG.
- `--build-arg LIBREDWG_VERSION=…`: a different LibreDWG version (0.14 or later).

### Windows (development / single server)

1. For office PDFs, either connect a converter service or, as a last resort, install LibreOffice:
   `winget install TheDocumentFoundation.LibreOffice`. `C:\Program Files\LibreOffice\program\soffice.exe` is found automatically.
2. LibreDWG: extract the Windows (win64) package from LibreDWG's GitHub releases page. Set the `dwg2dxf.exe` path with `CDE_DWG2DXF_PATH`.
3. Restart the server. The `viewers: soffice …, dwg2dxf …` line in the log shows the paths found.

### Linux

```sh
# LibreDWG from source (not in the Debian/Ubuntu packages):
curl -fsSL https://ftp.gnu.org/gnu/libredwg/libredwg-0.14.tar.xz | tar -xJ
cd libredwg-0.14 && ./configure --disable-bindings --disable-shared && make -j && sudo make install-strip
```

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `CDE_OFFICE_CONVERTER`, `CDE_OFFICE_CONVERTER_URL` | `auto`, empty | Default converter (the administration page takes precedence). See OFFICE_INTEGRATION.md. |
| `CDE_SOFFICE_PATH` | install paths, then PATH | Last-resort soffice path. If set but the file does not exist, it counts as "no tool". |
| `CDE_DWG2DXF_PATH` | install paths, then PATH | dwg2dxf path. |
| `CDE_DWG_CONVERTER` | `libredwg` | DWG reader: `libredwg`, `acadrust` (sitekeep-dwg) or `auto` (sitekeep-dwg, LibreDWG fallback). See "DWG readers". |
| `CDE_ACADRUST_PATH` | `/usr/local/bin/sitekeep-dwg`, then PATH | sitekeep-dwg path. |
| `CDE_CONVERT_TIMEOUT_MS` | 180000 | Default timeout for a single conversion. If exceeded, the preview is `failed`. |
| `CDE_MODEL_THUMB_MAX_MB` | 500 | Models whose IFC is larger get no thumbnail (`0`: no model thumbnails). See "File thumbnails". |
| `CDE_MODEL_THUMB_BACKFILL` | 200 | Current model versions without a thumbnail queued at each start (`0`: only lazily). |

Local soffice and dwg2dxf run in their own temporary folder for each conversion; one conversion runs at a time.
The administrator can also see the status with `GET /api/v1/admin/converters` (`office` field: active converter).

## API

| Endpoint | What it does |
|---|---|
| `GET /projects/:pid/versions/:vid/preview` | Viewer type, preview states (queues missing ones) and `pdfConverter` (whether the server can make office PDFs). |
| `POST /projects/:pid/versions/:vid/preview/:kind` | Request / retry a preview (`pdf`, `sheet`, `dxf`, `scene`, `text`). |
| `GET /projects/:pid/versions/:vid/preview/:kind` | The preview itself (PDF, gzip JSON, DXF, 2D scene, plain text). `scene`: `Content-Encoding: gzip`, `ETag` + `Cache-Control: private, no-cache` (the browser revalidates with 304), `X-Scene-Bytes` (uncompressed size, for progress), `?space=model` model space only. |
| `GET /projects/:pid/folders/:fid/markup-counts` | Markup and issue counts of the folder's files the caller may see (the Documents list's Markups / Issues columns). |
| `GET /projects/:pid/versions/:vid/pdf` | PDF for the PDF viewer: the file itself or the PDF of an office file. |
| `GET /projects/:pid/versions/:vid/media` | Image/video/audio/text content and office files drawn in the browser (docx, odt, pptx), with `Range` support. |
| `GET /projects/:pid/versions/:vid/thumbnail` | The picture of a model or drawing (`image/webp`, `ETag`, 304); `202 {status}` while it is being made (queued the first time it is asked for), 404 when there is none. View permission; not for watermarked classes. |
| `GET /admin/converters` | Status of the office converter, soffice and dwg2dxf (administrator). |

Database: `version_previews` (version × kind: status, file, error, meta) and `version_texts` (search text).
The IFC `file_versions.derivative_*` fields were not touched. Migration: `apps/server/drizzle/0017_viewers.sql`.

## Limitations

- Spreadsheet: at most 2 million cells, 200 000 rows and 1000 columns per sheet; anything beyond is cut ("cut off at the limit").
  Cell colours, borders, conditional formatting, charts and images are not shown. Formulas are not recalculated.
- Excel's "frozen panes" are not read; there is a "Freeze First Row" button instead.
- Presentation notes are read from pptx only.
- DWG/DXF: Noto Sans instead of SHX fonts. DWG support depends on LibreDWG (R2000–R2018 mostly readable; HELIX, ACAD_TABLE,
  ARC_DIMENSION and the content of some dynamic blocks are lost in the conversion, see #216). No text search in binary DXF.
  Measurement and snapping work on the drawn geometry in the model view (see below), not on a layout. Layouts: viewports are
  clipped to their rectangle (a polygonal clip boundary is drawn as its rectangle), per-viewport layer freezes and
  non-plan views are not applied; pictures are placeholders (the raster file is not in the drawing).
  Civil 3D objects (alignments, corridors, surfaces…) cannot be read with open-source tools; these drawings are explained with a card.
- Image: TIFF and HEIC do not open in the browser. Video/audio is limited to codecs the browser supports.
- E-mail: .msg is not supported. Attachments do not open; only their names are listed.
- The text viewer shows the first 2 MB / 50 000 lines of a file.
- Word (browser): pages come from the page breaks Word saved and from manual page breaks; the browser does not paginate
  by itself. So the page count is approximate, and a long section spills onto the next sheet when printed. Field codes (page number) show the last
  value stored in the file. Tracked changes and comments are not shown. If a font is not on the computer, a similar one is used.
- ODT (browser): simple view; no page layout, headers/footers, footnotes or text box positioning.
- Presentation (browser): no animations or transitions, video/audio is not played. Non-embedded fonts may look different.
  Word files over 60 MB and presentations over 80 MB ask first with a "Large File" card (browser memory).
- Browser printing is approximate. The exact result is the converter's PDF; that in turn depends on the fonts installed on the server.

## Test

`npm test` needs neither LibreOffice nor LibreDWG: the converters are tested with a fake process (mock)
(success, timeout, no tool, error, Civil 3D). Tests: `apps/server/test/viewers.test.ts`, `apps/server/test/cad-scene.test.ts`
(DXF repair, drawing check, 2D scene: byte-for-byte identical to the scene the browser builds, upload path decision) and `packages/shared/test/viewers.test.ts`.
File thumbnails: `apps/server/test/viewers/file-thumbnails.test.ts` (the rasteriser and the scene drawing, the job after
a conversion and after a scene, lazy and start-up backfill, waiting for memory, permissions; IFC and DXF fixtures) and
`e2e/specs/documents-file-thumbnails.spec.ts` (share dialog cards and file drawer).
The drawings in the tests are synthetic (thousands of LINEs inside a block, an empty drawing with AECC classes); no real project drawing goes into the repository.
Web helpers (ODT reader, search in document, print dimensions) are under `apps/web/test/` and run with `npm test` at the root.
