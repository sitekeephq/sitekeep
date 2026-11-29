# Data Connector (OData feed for Power BI and Excel)

A read-only OData v4 feed of SiteKeep data for BI tools (#207, priority 3). It is **off by default**.

## Turning it on

Yönetim → Gizlilik Merkezi → Dış Bağlantılar → **Veri Bağlayıcı (OData, Power BI ve Excel)** → on. Only a system administrator can switch it. While it is off every feed address answers 404. "Tüm Dış Bağlantıları Kapat" (kill switch) suspends API keys, so the feed stops with it. Every change of the switch is audited (`privacy.connection_updated`).

## Connecting

1. Hesabım → API Anahtarları → create a **read** key (optionally limited to some projects).
2. Feed address: `https://<your server>/api/v1/odata`
3. Power BI Desktop: Veri Al → OData akışı → the address above → **Temel (Basic)**: user name anything (e.g. `powerbi`), password = the API key. Excel: Veri → Veri Al → Diğer Kaynaklardan → OData Akışından, same credentials.
4. Or use the Power Query template [`powerbi/SiteKeep.pq`](powerbi/SiteKeep.pq): paste it into a blank query (Gelişmiş Düzenleyici) and set `ServerUrl`.

Basic credentials are accepted on the feed only, and only with an API key (never a browser session token). Bearer (`Authorization: Bearer sitekeep_…`) works too.

## What you get

| Entity set | Rows |
| --- | --- |
| `Projects` | Projects the key's user is a member of (system administrators: all active projects) |
| `Documents` | The current version of every file in folders the user can view: name, document code, folder path, version, revision, suitability, CDE status, size, upload time and uploader |
| `Issues` | Issues of those projects: number, title, status, priority, type, assignee, due date, created / updated |

Always within the key's project limit; deleted files and archived projects are never included. The data is exactly what the user sees in the app — the feed adds no permissions.

Query options: `$filter` (`Prop eq 'value'` / `ne`, joined with `and`; e.g. `ProjectId eq '…' and Status eq 'open'`), `$select`, `$top` (default 1000, max 5000), `$skip`, `$count=true`. Larger results page with `@odata.nextLink`, which Power BI follows.

## Audit

Every feed request writes `odata.read` (entity set, rows returned, page, total) to the audit log with the key's user.

## Not yet

A `.pbit` report template (a binary Power BI file) is not shipped; the Power Query file above builds the same tables. Works, RFIs and module data (contracts, schedule) can be added as entity sets later.
