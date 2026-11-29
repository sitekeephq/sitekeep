# Privacy

SiteKeep is a privacy-first CDE. This document describes what leaves the server, when, and where to.

## Principle

- Data stays on the customer's server, unless an administrator enables an integration (AI, e-mail, sign-in, Autodesk).
- The server does not send data out on its own. There is no telemetry, no usage statistics and no update check.
- Every external connection is turned on by an administrator. All of them are visible in **Administration → Privacy Centre**.
- Every external call is logged. The log never holds content.
- One switch, **Turn Off All External Connections**, stops every outbound call to a server outside the network, stops the AI task queue for external clients and suspends API access keys and OAuth access tokens ([what it covers](#turn-off-all-external-connections)).

## Data flows

In the default installation, the server makes no connections outside the network. The following run only if an administrator configures them.

| Connection (id) | When | What is sent | Purpose in the log |
|---|---|---|---|
| AI provider (Ollama, vLLM, DeepSeek, Claude…) (`ai:<providerId>`) | When an AI feature is used | Prompt: the question, summaries of related records. Personal data is masked in prompts that leave the network (also for Ollama `:cloud` models on a local address, [below](#ollama-cloud-models-and-ai-gateways)); masked prompts remain personal data. | `yapay_zeka:<sağlayıcı>` |
| Report model (`AI_BASE_URL`) (`ai:env`) | When the report builder is used | Dataset schema and the request | `yapay_zeka:rapor` |
| Personal Claude API / Cursor (`ai:personal:anthropic`, `ai:personal:cursor`; AI module) | When a user runs an AI feature with their own key | As for an AI provider | `yapay_zeka:anthropic`, `yapay_zeka:cursor` |
| Email server (SMTP) (`smtp`) | When an official letter is sent with "Send"; when a person without an account is [invited](INVITATIONS.md) (or the invitation is sent again); when a [security alert](SECURITY_LOG.md#e-mail) is raised and alert recipients are set; when documents are sent by link to external recipients with "send by e-mail" ([document sharing](DOCUMENT_SHARING.md)); when a [workflow notification](WORKFLOW_EMAIL.md) is e-mailed (a step or work item assigned, due soon, overdue, a decision) | Letter text and PDF attachment, recipients; for an invitation: the invited address, the inviter's and the project's name and the single-use link; for a security alert: the alert's name, text and time to the configured addresses, no personal data; for a shared-documents mail: the recipient's address, the sender's and the project's name, the title and the link (never the password); for a workflow notification: the title, project code, due date and link of the step or record to the person it concerns | `eposta` (invitations: detail `kind: invitation`; alerts: `kind: security_alert`; workflow: `kind: workflow_notification`, no address; sharing: `kind: share`) |
| Office editor (ONLYOFFICE / Collabora) (`office:editor`) | Editor settings and opening a file | Server: only the discovery request. The editor fetches the file from the CDE itself over WOPI. | `ofis:onlyoffice`, `ofis:collabora` |
| Office → PDF converter (ONLYOFFICE, Collabora, Gotenberg) (`office:converter`) | Office file preview | The file to convert | `ofis:<dönüştürücü>` |
| Sign in with Google (`google`) | When a user chooses Google sign-in | OAuth code to `oauth2.googleapis.com`; the verified email information is then read from `openidconnect.googleapis.com` | `giris:google` — [Sign in with Google](GOOGLE_SIGN_IN.md) |
| Sign in with an OpenID Connect provider (Entra ID, Keycloak, Okta…) (`oidc:<providerId>`, one per provider) | When a user chooses the provider's button | Discovery document and signing keys (JWKS) are read from the provider; the sign-in code and PKCE verifier (with the client secret, if any) go to its token endpoint; the userinfo endpoint is asked only when the ID token has no e-mail address | `giris:oidc` — [Sign in with OpenID Connect](OIDC_SIGN_IN.md) |
| Licence activation (`license`) | When an administrator activates a licence key, presses "Check Now", and once a day while the licence was activated online | Activation key or licence id, installation id, a random nonce, version and build date, CPU count and RAM size, number of active users; no names, e-mail addresses or project data. Replies are signed; an unsigned reply changes nothing | `lisans` |
| Update check (`updates`) | **Off until an administrator turns it on** (System Status, one click). Then once a day, and whenever an administrator presses "Check for updates" (that button works while the daily check is off, but never past the connection switch or the kill switch) | One plain `GET` to `api.github.com/repos/sitekeephq/sitekeep/releases/latest` (`SITEKEEP_UPDATE_URL` replaces the address, e.g. a mirror in a closed network). The only identifying text is `User-Agent: SiteKeep/<version>`. Nothing else: no installation id, no counts, no account data, no cookies. SiteKeep reads the release number, link and date; drafts and pre-releases are ignored. Enterprise installations with online licensing also learn the latest version from the licence reply, without this call | `guncelleme` |
| Weather for daily reports (`weather`; Field module, from 0.10.0) | **Off by default.** Only after a system administrator turns it on here and a project administrator sets the provider and site coordinates (Formlar → Şablonlar → Hava durumu): when a daily report is made or "Hava durumunu getir" is pressed (once per project and day, kept), and the place search of that setting | Site coordinates and the date (place search: the typed place name). No names, no form content. To `api.open-meteo.com`, `archive-api.open-meteo.com`, `geocoding-api.open-meteo.com` | `hava_durumu` |
| Autodesk APS / ACC (`autodesk`; Connect module) | When a project administrator sets up the connection and when sync runs | OAuth code and read-only project API requests to `developer.api.autodesk.com`; file content is downloaded from the short-lived signed addresses Autodesk gives. ACC records are brought into the CDE | `entegrasyon:autodesk` |
| Autodesk: sending from SiteKeep to ACC (`autodesk-push`; Connect module, from 0.7.0) | Only in projects whose project manager turned a SiteKeep → ACC direction on (audited), after each sync and on "Send Now" | New versions of files in the mapped folders whose ISO state the mapping sends (Shared / Published by default; never WIP unless chosen): content, name, revision, suitability, title; issues (title, description, status, due date) and their comments; new RFIs (title, question). To `developer.api.autodesk.com` and the signed S3 upload addresses (`*.amazonaws.com`). Turning it off stops what leaves SiteKeep; bringing from ACC goes on | `entegrasyon:autodesk-gonderim` — [Forma Sync → Two-way](FORMA_SYNC.md#two-way-sync-connect-070) |

**File storage on a bucket** ([object storage](../onprem/object-storage.md): `CDE_STORAGE=s3` or `gcs`) is not in
this table: a bucket the operator configures as the primary store is where SiteKeep keeps its files, like the
database server. It is not an external connection in this sense, is not in the External Connections list, is not
logged per request, and **Turn Off All External Connections** does not stop it. The provider (or the operator's own
MinIO) is a processor to name in the privacy statement; the Privacy Centre summary shows the bucket as the place
where files are kept. Files reach the browser only through SiteKeep's permission checks, never by a bucket link.

The SMTP server itself is set in Administration → E-mail (SMTP) (or by `CDE_SMTP_URL` / `CDE_SMTP_FROM`, which win and lock
the screen; see [Docker Compose](../onprem/docker-compose.md#e-mail-smtp)); the on/off switch stays here. A test e-mail from that
screen goes through this connection too (`eposta`, detail `kind: smtp_test`), so it is refused while the connection is off.
The SMTP password is stored encrypted and is not part of any log or audit entry.

Switching **Email server (SMTP)** off in External Connections (or the kill switch, for a server outside
the network) stops invitation e-mails too: the invitation is still created and the inviter gets the
link to hand over; nothing is sent. Only the hash of an invitation token is stored, and the link
carries the token in the URL fragment, so it does not appear in request logs.

Inbound connections (the server does not connect out; the client connects to the CDE):

- **MCP server:** clients such as Claude and ChatGPT connect with an access key. They read as much data as the key permits. Access keys are suspended while **Turn Off All External Connections** is on.
- **AI task queue:** a connected client picks up the prompt of a pending task. The client is an external AI.
- **OAuth applications (OpenCDE):** an application the user has authorised receives data within the approved scope. OAuth access tokens are suspended while **Turn Off All External Connections** is on.
- **External document links ([Document sharing](DOCUMENT_SHARING.md)):** a person without an account downloads the files of a link with a random key (stored only as a hash), before it expires. An administrator can switch the feature off; the kill switch suspends it as well. Every download is in the audit log.

Browser side: pages are served with a strict content security policy (CSP). The browser loads no scripts, fonts or images from other sites. The only exception is the address of the configured office editor.

## Outbound connection log

Every external call on the server goes through a single helper (`apps/server/src/privacy/outbound.ts`). A test fails if a new `fetch(` call is written outside this helper.

What is recorded for each call:

- time, purpose, host name, method;
- bytes sent and received, HTTP status, duration;
- requesting user and project (if known);
- for AI calls: feature, provider, model, number of characters sent, counts of masked data.

Content, prompts, responses and file names are not recorded. Records are kept for 90 days by default. The period is changed in the Privacy Centre. Expired records are deleted daily. The log can be downloaded as CSV.

## Audit log: IP address and user agent

The [audit log](AUDIT_LOG.md) stores, for every row written during a request, the client's **IP
address** and the browser's **user agent** (at most 500 characters), next to the person, the time and
what they did. This includes viewing a document (once per person, version and 15 minutes),
downloading, moving, deleting, restoring and permission changes (decision D-9 of the ISO 19650 work).
E-mail addresses an event names (a failed sign-in, an invitation) are personal data of the same kind.

These values are kept **apart from the hash chain**, in `audit_personal`, so they can be deleted
without breaking it ([personal data](AUDIT_LOG.md#personal-data)). The chained row keeps only a keyed
hash (HMAC with a key derived from the installation's secret key): a failed sign-in for an unknown
address records the hash of the address, not the address, and the account when the address belongs
to one.

- **Purpose:** an ISO 19650 audit trail that shows who acted, when and from where; evidence in
  disputes and security investigations.
- **Who sees it:** project administrators (their project's log, CSV) and system administrators (the
  whole log). Other members see a file's history without IP address and user agent.
- **Behind a reverse proxy** the proxy must be trusted (`CDE_TRUST_PROXY`; a proxy on the same host is by default) so the address of the client, not of the proxy, is stored ([reverse proxy](../onprem/reverse-proxy.md)).
- **Retention: 12 months by default.** Privacy Centre → Settings → **Audit Log Personal Data
  Retention (months)** (1 to 120). A daily job deletes the IP address, user agent and e-mail of rows
  older than that and records the count in the log (`audit.personal_expired`). The rows themselves
  (who, what, when) are kept for the life of the installation unless an administrator sets an audit
  log retention (Privacy Centre → Retention, at least one year; [retention and
  truncation](AUDIT_LOG.md#retention-and-truncation)): the log is append-only and hash-chained, and
  the chain check still passes after either deletion. Screens and CSV then show "deleted (retention)".
- **Erasure:** one person's personal audit data (rows they wrote, rows naming their e-mail address)
  can be deleted on its own (`eraseAuditPersonal`, `audit.personal_erased`); their rows stay under
  their user id. **Erase and pseudonymise user** ([data subject rights](DATA_SUBJECT_RIGHTS.md#erase-and-pseudonymise-user)) uses it,
  including the addresses the account had before an e-mail correction.
- **Rows from before this split** (migration 0049): rows from before the hash chain had theirs moved
  by the migration. Rows chained between migrations 0043 and 0049 still hold their IP address and
  user agent inside the chained content, because changing them would break the chain; they are not
  covered by retention or erasure until an administrator runs the audited **re-seal**
  (`npm run audit:reseal`, [re-seal](AUDIT_LOG.md#re-seal)). The migration records how many there are.
- Background work (jobs, automatic steps) writes rows without IP address and user agent.

## Sign-in security: personal data

[Sign-in security](SIGN_IN_SECURITY.md) (failed-attempt limits, two-factor authentication, session
lifetimes) processes:

- **Failed-attempt counts:** the e-mail address typed and the client IP address with the time of each
  failure, **in memory only**, for the set window (default 15 minutes); never written to disk, gone on
  restart. A lock is written to the audit log (`auth.locked`) like a failed sign-in: the address in
  `audit_personal` (retention above), its hash in the chain.
- **Two-factor:** per user the authenticator secret (encrypted with the installation's secret key),
  the hashes of the recovery codes, when it was turned on and the last used time step. Deleted when
  the user turns it off, when an administrator resets it and with the account. Nothing is sent to
  an external service: the QR code is drawn by the server.
- **Sessions:** start, last use (at most once a minute) and expiry of each browser session; deleted
  when the session ends (absolute or idle limit, sign-out, "sign out everywhere", password change)
  by the daily retention job at the latest. No IP address or user agent is stored with a session.
- **Password rules:** the new password is checked against a bundled list and against the person's
  name and e-mail address on the server; nothing leaves the network.

## Security log, alerts and the auditor: personal data

The [security log](SECURITY_LOG.md) is a view of the audit log: it stores nothing of its own, and
shows the IP address and user agent only while the audit log keeps them (retention above).

- **Security alerts** (`security_alert`): the rule, counts and thresholds, the user id of the person
  concerned (failed sign-ins of an account, bulk downloads, a new administrator), who handled it and
  when; never an IP address or an e-mail address (an unknown address typed at sign-in is identified
  by its keyed hash only). Alerts are kept like the audit log. The person's user id becomes a
  pseudonym when the account is [erased and pseudonymised](DATA_SUBJECT_RIGHTS.md#erase-and-pseudonymise-user).
- **Alert e-mail:** the recipient addresses are stored in `system_settings` (the audit row records
  how many, not which); the e-mail carries no personal data. It goes out only over SMTP allowed in
  External Connections.
- **Auditor:** sees the same personal data as a system administrator in these screens (who signed in
  from which address, the Privacy Centre's outbound log), read-only, and no file contents unless also
  a project member. Give the role to the people who check compliance (DPO, internal audit) and
  record it in the processing inventory.

## Data minimisation in AI

In every prompt sent to a model outside the network, the following data is replaced with placeholders:

- email addresses → `[E-POSTA_1]`
- Turkish phone numbers (+90, 0, area code, with or without spaces) → `[TELEFON_1]`
- Turkish national ID (TC kimlik) numbers (those with a valid check digit) → `[TCKN_1]`
- TR IBANs → `[IBAN_1]`
- full names of project members → role and company, e.g. `[Proje Müdürü (Poyraz)]` (can be turned off in settings)

The mapping is kept in memory only for the duration of that call. Placeholders in the model's response are replaced with the originals before the response is shown to the same user. The mapping is never written anywhere.

Masking is off by default for local models. If **Mask for the Local Model Too** is turned on, the local model also receives a masked prompt.

Masking is data minimisation, not anonymisation: **masked prompts remain personal data**, and sending
them to a cloud provider is still a transfer ([AI providers](AI_PROVIDERS.md#transfers-abroad-kvkk-and-gdpr)).

### Ollama cloud models and AI gateways

A model whose tag ends in `cloud` (Ollama's `:cloud` models, e.g. `gpt-oss:120b-cloud`,
`glm-4.6:cloud`) runs in the Ollama cloud although its address is the local Ollama server. SiteKeep
treats it as an **external provider even when the address is local**: its prompts are masked, the
external-AI policy (mode and per-project approval) and the kill switch stop it, and its outbound log
rows are marked external (not "internal").

SiteKeep checks the address and the model name only. **It cannot see whether a local server or AI
gateway (on 127.0.0.1 or the LAN) forwards a request to a cloud service.** If one does, the
administrator must treat it as external and record the transfer ([AI providers](AI_PROVIDERS.md#ollama-cloud-models-and-ai-gateways)).

## Turn off all external connections

When the **Turn Off All External Connections** switch in the Privacy Centre is turned on:

- The server does not connect to any address outside the network. The call stops with a clear error in the user's language and is logged as "Blocked". Ollama `:cloud` models count as outside the network although their address is local ([above](#ollama-cloud-models-and-ai-gateways)).
- The AI mode becomes fully local (`local_only`). The selected mode is kept and comes back when the switch is turned off.
- The task queue for external AI clients stops.
- **API access keys** (MCP clients, scripts) and **OAuth access tokens** (OpenCDE applications) are
  suspended: requests that use them are refused with `403 access_suspended`. Nothing is deleted; they
  work again when the switch is turned off. Browser sign-ins are not affected.
- Scheduled Autodesk sync stops, and nothing is sent from SiteKeep to ACC (two-way Forma Sync: file pushes wait as "stopped", record pushes are not made).
- Administrators see a warning banner at the top of every page.

What it does **not** cover: a local server or gateway that itself forwards requests to the internet
(SiteKeep cannot see this, [above](#ollama-cloud-models-and-ai-gateways)), people signed in with the
browser, and connections the operator runs outside SiteKeep (backups, remote administration).

The local network is defined as:

- private IP ranges (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, IPv6 fc00::/7 and fe80::/10);
- names ending in `localhost`, `.local`, `.lan`, `.internal`, `.home.arpa`, and single-label names (e.g. `ollama` in Docker);
- the administrator's **Internal Network Servers** list: a full name, `*.firma.com.tr`, or an IPv4 range such as `100.64.0.0/10`.

Each connection can also be turned off individually from the **External Connections** list.

## External Connections list

**Administration → Privacy Centre → External Connections** lists every outbound connection of the
table above that this installation has: the core's, and those of the installed modules (Autodesk only
when the Connect module is installed). Each row shows the servers it connects to, whether they are
inside or outside the network, the time of the last logged call and an on/off switch. A switched-off
connection refuses its calls before connecting and logs them as "Blocked"; turning a switch on or
off is written to the audit log (`privacy.connection_updated`, with the connection id).

- **Sign in with Google** is listed even when it is not configured. Switched off (or with all external
  connections off) the sign-in and invitation pages show no Google button and the server refuses
  every step of the Google flow (`/login?authError=google_disabled`).
- **OpenID Connect providers** are listed one per provider added under Administration → Sign-in
  Security (`oidc:<providerId>`, host of the issuer). Switched off (or, for a provider outside the
  network, with all external connections off) its button disappears from the sign-in page and every
  step of its flow is refused before connecting (`/login?authError=oidc_disabled`)
  ([OpenID Connect sign-in](OIDC_SIGN_IN.md)).
- **Modules** declare their connections with `registerPrivacyConnection({ id, name, description, hosts,
  defaultEnabled })` from the SDK ([modules](../modules/README.md#outbound-connections)). The SDK's
  `outboundFetch` / `outboundCall` refuse a module call whose `connection` is not declared, so a
  module cannot reach a server the list does not show. A connection with `defaultEnabled: false`
  stays off until an administrator turns it on. Module releases built before SDK 0.15.0 are declared
  by the core on their behalf (`apps/server/src/privacy/legacy-connections.ts`).
- A test (`apps/server/test/auth/privacy-connections.test.ts`) fails when an `outboundFetch` /
  `outboundCall` in the core or in an installed module names a connection that has no row in the list.

## Storage and deletion of Autodesk data

User names, emails, companies, issues, forms, reviews, RFIs and submittal records brought in from ACC are stored in the project
database. OAuth access and refresh tokens are kept encrypted with AES-GCM using `CDE_SECRET_KEY`;
they are not written to the UI or the outbound connection log.

- The mapping between the source record and the CDE record is kept; re-syncing the same record does not create a copy.
- There is no separate retention period for imported records (and no per-project retention setting):
  they are kept like records created in SiteKeep, until they are deleted in their module or the project
  is deleted. Turning off the connection stops new syncs; it does not delete records brought in earlier.
  The retention periods that exist are installation-wide, in Privacy Centre → Retention
  ([data subject rights and retention](DATA_SUBJECT_RIGHTS.md#retention)).
- A project administrator can turn off the connection in the project settings; imported local records are managed
  by the normal deletion/archiving rules of their own modules. When the project is deleted, the connection, the encrypted
  tokens, the raw sync records and the mappings are deleted relationally.
- Transferring personal data from ACC to the CDE and setting the retention period are the responsibility of the
  data controller organisation.

## Data subject rights and retention

Requests of a person about their data, and how long data is kept, are described in
[data subject rights and retention](DATA_SUBJECT_RIGHTS.md):

- **Access and portability:** Administration → Users → **Personal Data** → export (ZIP of JSON and
  CSV, built in the background); each person can also export their own data from My account.
- **Rectification:** names and companies are edited in Administration → Users; the e-mail address with
  **Change E-mail** (unique, audited, sessions end).
- **Erasure:** **Erase and pseudonymise user** supports GDPR Art. 17 / KVKK m.7: identifying data is
  erased and history pseudonymised (under "Deleted user #…"). Pseudonymised records remain personal
  data and are kept only under an Art. 17(3) exception / KVKK m.5(2) condition, then deleted at the end
  of the retention period. Personal data inside free text (comments, letters, descriptions) and inside
  file contents is not removed automatically; that is the data controller's decision.
- **Restriction of processing:** disabling an account (`PATCH /api/v1/users/:id` with
  `{ "disabled": true }`, system administrators; audited `user.updated`) is the restriction: the person cannot sign in and no API key, OAuth token or session of theirs is accepted
  (`apps/server/src/app/build-app.ts`), while their data stays unchanged and is not used further by
  the account. Re-enable it to lift the restriction. No separate feature is needed.
- **Retention:** Privacy Centre → **Retention**: recycle bin auto-purge (off by default), audit log
  retention (unlimited by default), and cleanups that always run (expired sessions and keys, old
  invitations, old exports); the daily job writes a **disposal record** that can be downloaded as CSV.

## Privacy notice and compliance documents

- **Privacy notice:** the organisation's notice ("aydınlatma metni") on the sign-in and invitation
  pages, with an optional "I have read it" checkbox whose acceptance is recorded per version
  ([privacy notice](PRIVACY_NOTICE.md)).
- **For the data controller:** personal data inventory, records of processing and VERBİS helper, DPIA
  helper, subprocessors and transfers, law mapping and the limits of masking: [compliance](../compliance/README.md).

## KVKK notes

KVKK is the Turkish Personal Data Protection Law.

- The organisation is the data controller. SiteKeep processes the data on the organisation's server.
- Using a cloud AI provider is a transfer of data abroad (KVKK m.9 as amended by Law No. 7499: a
  m.5/m.6 condition plus an adequacy decision or the Board's standard contract, notified to the
  Authority within five working days of signing, m.9(5); explicit consent only for incidental
  transfers, m.9(6)(a); [AI providers](AI_PROVIDERS.md#transfers-abroad-kvkk-and-gdpr)). Therefore:
  - the system administrator turns on an external provider, and each project needs per-project
    approval (an administrative setting, not explicit consent);
  - personal data is masked (masked prompts remain personal data);
  - every call is logged.
- The organisation should assess the provider's data processing agreement and the transfer mechanism.
- The outbound connection log can be used as evidence for the transfer inventory and for audits.
- The audit log keeps IP addresses, user agents and e-mail addresses for the retention period set in
  the Privacy Centre (default 12 months; KVKK m.4(2)(d), GDPR Art. 5(1)(e)) and the event rows for the
  life of the installation ([above](#audit-log-ip-address-and-user-agent)); the organisation records
  both in its processing inventory. The keyed hashes that stay in the chain are pseudonymised data,
  not anonymous data, while the installation's secret key exists.
- Security alerts (Administration, [security log](SECURITY_LOG.md#breach-notification-gdpr--kvkk))
  mark when the organisation may have become aware of a breach: KVKK m.12(5) asks for notification of
  the Board as soon as possible (72 hours by the Board's decision 2019/10, with the reasons for any
  delay and a record of the breach; notification of the data subjects: decision 2019/271); GDPR
  Art. 33(1) "without undue delay and, where feasible, within 72 hours". A read-only **auditor** (the DPO, internal audit) can follow the security log and the
  Privacy Centre without administrator rights.
- The disposal record (Privacy Centre → Retention → CSV) lists what the retention job deleted, by
  category, with counts and dates: a basis for the periodic destruction record of the Regulation on
  the Deletion, Destruction or Anonymisation of Personal Data. Periodic destruction must run at
  intervals of no more than six months (Art. 11) and each operation's record is kept for at least three years (Art. 7);
  SiteKeep's job runs daily and the application never deletes `disposal_log` rows (kept for the life
  of the installation). A retention and destruction policy is mandatory for controllers that must
  register with VERBİS (Art. 5); the organisation's own policy decides the periods.
- Masking is a security layer, not full anonymisation. Indirect identifiers in free text (e.g. address, job title) are not masked.

## Security headers

On every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy` (camera only for this site; form photos), `Cross-Origin-Opener-Policy: same-origin-allow-popups`. `Strict-Transport-Security` when served over HTTPS.

`Content-Security-Policy` on pages: own files only, wasm (pdf.js, web-ifc), `blob:` workers, `data:`/`blob:` images. Inline scripts in the report frame run with a nonce generated per page. `frame-ancestors 'self'`.

OAuth paths (`/oauth2/*`, consent page) do not get COOP, for clients that use pop-ups. Paths that set their own CSP (preview, markup, comparison report) keep their own policy.

## Roadmap (phase 2)

- On-disk encryption for stored files. Until then, disk and backup encryption are the operator's
  ([encryption at rest](../onprem/docker-compose.md#encryption-at-rest)).
- Retention policies by project, folder and record type (the installation-wide periods exist:
  [retention](DATA_SUBJECT_RIGHTS.md#retention)).
- Enterprise single sign-on (SSO). Two-factor authentication is done: [sign-in security](SIGN_IN_SECURITY.md).
- Full project export is done: one ZIP in open formats (files with every version, BCF 3.0 issues, JSON and
  CSV records, checksums) that another SiteKeep installation restores and another CDE can read
  ([full project export and restore](PROJECT_EXPORT.md)).
- Masking of task queue prompts as well.
