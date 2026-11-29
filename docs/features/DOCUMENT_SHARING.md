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

The list of links of a file shows every link (yours; a project administrator sees all), its status (active, expired,
revoked) and **Revoke**. A revoked link stops working at once.

The page behind a link is `/share#<key>`. The key is in the fragment, so it is not sent to the server in the address
and does not leave in a Referer header. The page asks for the password, lists the files and downloads them.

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
| Audit | `share.created`, `share.opened`, `share.downloaded` (with the link, recipient, file and version; IP address and user agent as for other audit rows) and `share.revoked`. |
| Permission to share | Only people who may download a file can put it in a link. |
| Administrator switch | Administration → "External document links": off = no new links and existing links stop opening. "Turn Off All External Connections" (Privacy Centre) suspends them too. |

## API

- `GET /sharing/settings` (signed in): switch, longest life, whether links are in use now.
- `GET|PUT /admin/sharing` (administrators): `{ externalLinksEnabled, maxDays }`.
- `GET /projects/:pid/shares`, `POST /projects/:pid/shares`, `DELETE /projects/:pid/shares/:id` (signed in).
  `POST` takes `{ versionIds, title, message?, expiresInDays?, password?, recipients?: [{ name, email? }], sendMail? }`
  and answers with the links (the only time the keys are returned).
- Public: `POST /public/shares/open`, `POST /public/shares/ticket`, `GET /public/shares/file/:ticket`.

## Privacy

In the [Privacy Centre](PRIVACY.md) the feature is an inbound connection ("External Document Links") with the number of
open links. The server makes no outbound connection for it, except the optional e-mail through the configured mail
server (purpose `eposta`, detail `kind: share`).
