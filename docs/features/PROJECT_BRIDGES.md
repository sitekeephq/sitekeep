# Bridges between projects (Köprüler)

Share a folder (with its subfolders) or an issue of one project **read-only** into another project (#207, priority 3).

## Turning it on

Off by default. A system administrator turns it on in Yönetim → Gizlilik Merkezi → Dış Bağlantılar → **Projeler Arası Köprü** (audited). Off, every bridge address answers 404 and nothing is shared; existing bridges come back when it is turned on again.

## Sharing

Project menu → **Köprüler** → "Bu Projeden Paylaşılanlar": choose a folder or an issue of this project and the target project, then **Paylaş**. Only someone who administers **both** projects (or a system administrator) can make a bridge; the folder or issue must belong to this project. Administrators of either project revoke it.

## What the other project sees

"Bu Projeye Paylaşılanlar" lists the bridges into the project for every member:

- **Folder:** the current version of every file in the shared folder and its subfolders (deleted files never), with download. Nothing outside the shared folder: other folders, older versions, records.
- **Issue:** number, title, description, status, priority, due date and comments — read-only.

Members of the target project do not become members of the source project; every other address of the source project still answers 404 to them. A bridge stops sharing when its maker is no longer an administrator of the source project, when the source project is archived, or when it is revoked.

## Audit

`bridge.created` and `bridge.revoked` in both projects; every download through a bridge writes `file.downloaded` with `via: "bridge"` in both projects.
