# Assets register (Varlıklar)

A simple register of a project's equipment and installed items (#207, priority 3). Project menu → Planlama → **Varlıklar**.

## Fields

Code (unique in the project), name, category, status (Planlandı, Monte Edildi, Kullanımda, Devre Dışı, Söküldü), location (the project's location tree), model element (IFC GlobalId; "Modelde göster" opens the viewer with the element selected), manufacturer, model, serial number, installation date, warranty end, notes and linked documents.

## Permissions

- Every project member reads the register.
- Members create assets (read-only API keys cannot).
- The creator and project administrators change and delete an asset.
- Locations and documents must belong to the project. A linked document is listed only to people who can open its folder; someone who cannot see a linked document cannot unlink it by editing.
- Every change and every CSV export is written to the project's audit log (`asset.created`, `asset.updated`, `asset.deleted`, `asset.exported`).

## API

`GET/POST /projects/:pid/assets`, `GET/PATCH/DELETE /projects/:pid/assets/:id`, `GET /projects/:pid/assets.csv` (semicolon separated, UTF-8 with BOM, headers in the caller's language).

## Not yet

Maintenance plans, readings, QR labels and import from COBie.
