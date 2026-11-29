/**
 * Gizlilik Merkezi (Yönetim → Gizlilik Merkezi): system administrators; the GET routes also auditors
 * (read-only, docs/features/SECURITY_LOG.md#auditor):
 *   GET  /admin/privacy                     summary (statement, AI mode, data location, settings)
 *   GET  /admin/privacy/status              { killSwitch } for the admin banner
 *   PUT  /admin/privacy/settings            retention (outbound log, audit personal data, recycle bin, audit log),
 *                                           "iç ağ" list, redaction switches
 *   GET  /admin/privacy/disposals.csv       disposal record of the retention job (privacy/retention.ts)
 *   PUT  /admin/privacy/kill-switch         { on } "Tüm Dış Bağlantıları Kapat"
 *   GET  /admin/privacy/connections         every external connection: the core's (AI providers, SMTP, office,
 *                                           Google sign-in) and the ones modules declared (privacy/connections.ts)
 *   PUT  /admin/privacy/connections/:id     { enabled }
 *   GET  /admin/privacy/outbound            outbound log (purpose, host, from, to, blocked, limit, offset)
 *   GET  /admin/privacy/outbound.csv        the same rows as CSV (at most 10 000)
 */
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lte, max, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AUDIT_LOG_RETENTION, AUDIT_PERSONAL_RETENTION, TRASH_PURGE_DAYS, privacyStatement, type DisposalCategory, type OutboundLogRowDto, type PrivacyConnectionDto, type PrivacySummaryDto } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { bridgesEnabled, setBridgesEnabled } from "../bridges/routes.js";
import { odataEnabled, setOdataEnabled } from "../odata/routes.js";
import { setWebdavEnabled, setWebdavWriteEnabled, webdavEnabled, webdavWriteForcedOff, webdavWriteSwitch } from "../webdav/routes.js";
import { audit } from "../core/platform/audit.js";
import { isExternalProvider, isExternalUrl, lanEntryProblem } from "../ai/hosts.js";
import {
  getAiMode,
  getDefaultProviderId,
  getMcpSettings,
  getProviders,
  getStoredAiMode,
  getStoredAiTaskQueueSettings,
  putSetting,
} from "../ai/settings.js";
import { oauthClients, outboundLog, projectAiSettings, projects, shareLinks, tokens, users } from "../db/schema.js";
import { getSharingSettings } from "../modules/documents/share-settings.js";
import { toCsv } from "../docintel/export.js";
import { badRequest, forbidden } from "../core/platform/http.js";
import { requireSecurityReader } from "../core/security/system-roles.js";
import { officeConverterLabel, officeEditorLabel } from "@sitekeep/shared";
import { LocalStorage } from "../core/platform/storage.js";
import { hostOf } from "./outbound.js";
import { disposalRows } from "./retention.js";
import { AI_PROVIDER_CONNECTION, OIDC_PROVIDER_CONNECTION, knownConnectionId, privacyConnections } from "./connections.js";
import { getOidcProviders } from "../auth/oidc-settings.js";
import { GOOGLE_HOSTS } from "../auth/google-connection.js";
import { LICENSE_CONNECTION, licensingUrls } from "../license/online.js";
import { onlineState } from "../license/state.js";
import { UPDATES_CONNECTION, updateUrl } from "../updates/check.js";
import { getUpdateState } from "../updates/state.js";
import { DEFAULT_LANGUAGE, msg, render, requestLanguage, tFor, tReq } from "../i18n/index.js";
import { connectionDisabled, killSwitchOn, privacyState, savePrivacySettings, setConnectionEnabled, setKillSwitch } from "./settings.js";

function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw forbidden(msg("privacy:errors.adminOnly"));
}

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, render(DEFAULT_LANGUAGE, msg("privacy:errors.invalidDate")));

const logQuery = z.object({
  purpose: z.string().trim().max(120).optional(),
  host: z.string().trim().max(255).optional(),
  from: ymd.optional(),
  to: ymd.optional(),
  blocked: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function privacyRoutes(api: FastifyInstance, deps: ResolvedDeps) {
  const { db } = deps;

  async function summary(lang: string, showInfrastructure = false): Promise<PrivacySummaryDto> {
    const t = tFor(lang);
    const state = privacyState();
    const [mode, storedMode, external, byUser] = await Promise.all([
      getAiMode(db),
      getStoredAiMode(db),
      db
        .select({ id: projects.id, code: projects.code, name: projects.name })
        .from(projectAiSettings)
        .innerJoin(projects, eq(projects.id, projectAiSettings.projectId))
        .where(and(eq(projectAiSettings.allowExternal, true), eq(projectAiSettings.enabled, true)))
        .orderBy(asc(projects.name)),
      state.killSwitch.by
        ? db.select({ name: users.name }).from(users).where(eq(users.id, state.killSwitch.by))
        : Promise.resolve([] as { name: string }[]),
    ]);
    // Infrastructure (database address, bucket path) is never listed: system administrators see only the kinds, others nothing.
    const storage = !showInfrastructure ? "" : deps.storage instanceof LocalStorage ? t("privacy:data.localDiskKind") : t("privacy:data.objectStorageKind");
    const database = !showInfrastructure ? "" : deps.dbKind === "postgres" ? "PostgreSQL" : t("privacy:data.pglite");
    return {
      statement: privacyStatement(lang),
      killSwitch: { on: state.killSwitch.on, at: state.killSwitch.at, byName: byUser[0]?.name ?? null },
      ai: { mode, storedMode, externalProjects: external },
      data: { database, storage },
      settings: {
        logRetentionDays: state.settings.logRetentionDays,
        auditPersonalRetentionMonths: state.settings.auditPersonalRetentionMonths,
        trashPurgeDays: state.settings.trashPurgeDays,
        auditLogRetentionYears: state.settings.auditLogRetentionYears,
        lanHosts: state.settings.lanHosts,
        redactLocal: state.settings.redactLocal,
        redactNames: state.settings.redactNames,
        usageMetrics: state.settings.usageMetrics,
      },
    };
  }

  api.get("/admin/privacy", async (req) => {
    requireSecurityReader(req);
    return summary(requestLanguage(req), !!req.user?.isAdmin);
  });

  api.get("/admin/privacy/status", async (req) => {
    requireSecurityReader(req);
    return { killSwitch: killSwitchOn() };
  });

  api.put("/admin/privacy/settings", async (req) => {
    requireAdmin(req);
    const body = z
      .object({
        logRetentionDays: z.number().int().min(1).max(3650).optional(),
        auditPersonalRetentionMonths: z.number().int().min(AUDIT_PERSONAL_RETENTION.min).max(AUDIT_PERSONAL_RETENTION.max).optional(),
        trashPurgeDays: z
          .number()
          .int()
          .refine((d) => (TRASH_PURGE_DAYS as readonly number[]).includes(d))
          .nullable()
          .optional(),
        auditLogRetentionYears: z.number().int().min(AUDIT_LOG_RETENTION.min).max(AUDIT_LOG_RETENTION.max).nullable().optional(),
        lanHosts: z.array(z.string().trim().max(255)).max(200).optional(),
        redactLocal: z.boolean().optional(),
        redactNames: z.boolean().optional(),
        usageMetrics: z.boolean().optional(),
      })
      .parse(req.body);
    if (body.lanHosts) {
      const entries = body.lanHosts.filter(Boolean);
      const problems = entries.map(lanEntryProblem).filter((p): p is string => !!p);
      if (problems.length) throw badRequest(problems.join(" "));
      body.lanHosts = entries;
    }
    await savePrivacySettings(db, body, req.user!.id);
    await audit(db, { userId: req.user!.id, action: "settings.privacy_updated", details: body });
    return summary(requestLanguage(req), !!req.user?.isAdmin);
  });

  api.put("/admin/privacy/kill-switch", async (req) => {
    requireAdmin(req);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    await setKillSwitch(db, on, req.user!.id);
    // A cached editor discovery must not outlive the switch.
    deps.office.resetDiscovery();
    await audit(db, { userId: req.user!.id, action: on ? "privacy.kill_switch_on" : "privacy.kill_switch_off" });
    return summary(requestLanguage(req), !!req.user?.isAdmin);
  });

  // ---- Connections ---------------------------------------------------------------------------

  async function connections(lang: string): Promise<PrivacyConnectionDto[]> {
    const t = tFor(lang);
    const lastRows = await db
      .select({ connection: outboundLog.connection, at: max(outboundLog.at) })
      .from(outboundLog)
      .where(and(isNotNull(outboundLog.connection), eq(outboundLog.blocked, false)))
      .groupBy(outboundLog.connection);
    const last = new Map(lastRows.map((r) => [r.connection!, r.at ? new Date(r.at).toISOString() : null]));
    const declared = privacyConnections();
    const hostRows = declared.length
      ? await db
          .selectDistinct({ connection: outboundLog.connection, host: outboundLog.host })
          .from(outboundLog)
          .where(inArray(outboundLog.connection, declared.map((c) => c.id)))
      : [];
    const loc = (url: string | null | undefined): PrivacyConnectionDto["location"] => (url && isExternalUrl(url) ? "external" : "local");
    const out: PrivacyConnectionDto[] = [];

    const [providers, defaultId, mcp, queue] = await Promise.all([getProviders(db), getDefaultProviderId(db), getMcpSettings(db), getStoredAiTaskQueueSettings(db)]);
    for (const p of providers) {
      const id = `ai:${p.id}`;
      out.push({
        id,
        kind: "ai",
        name: p.name,
        host: hostOf(p.baseUrl),
        // A cloud model (Ollama ":cloud") is external although its address is local.
        location: isExternalProvider(p) ? "external" : "local",
        enabled: !connectionDisabled(id),
        toggleable: true,
        lastUsedAt: last.get(id) ?? null,
        notes: [p.model, ...(defaultId === p.id ? [t("privacy:connections.default")] : []), ...(p.apiKeyEnc ? [t("privacy:connections.apiKeyStored")] : [])],
      });
    }
    const envUrl = deps.reportLlm?.baseUrl;
    if (envUrl)
      out.push({
        id: "ai:env",
        kind: "ai",
        name: t("privacy:connections.reportModel"),
        host: hostOf(envUrl),
        location: loc(envUrl),
        enabled: !connectionDisabled("ai:env"),
        toggleable: true,
        lastUsedAt: last.get("ai:env") ?? null,
        notes: [t("privacy:connections.fromEnvironment")],
      });

    out.push({
      id: "smtp",
      kind: "smtp",
      name: t("privacy:connections.smtp"),
      host: deps.mailer ? (deps.mailer.host ?? null) : null,
      location: deps.mailer?.host ? loc(`smtp://${deps.mailer.host}`) : "local",
      enabled: !connectionDisabled("smtp"),
      toggleable: true,
      lastUsedAt: last.get("smtp") ?? null,
      notes: deps.mailer ? [t("privacy:connections.smtpSends")] : [t("privacy:connections.smtpNotConfigured")],
    });

    const cfg = await deps.office.config();
    const editorOn = cfg.editor.kind !== "none" && !!cfg.editor.url;
    out.push({
      id: "office:editor",
      kind: "office",
      name: editorOn ? t("privacy:connections.officeEditorWith", { name: officeEditorLabel(cfg.editor.kind, lang) }) : t("privacy:connections.officeEditor"),
      host: editorOn ? hostOf(cfg.editor.url!) : null,
      location: editorOn ? loc(cfg.editor.url) : "local",
      enabled: !connectionDisabled("office:editor"),
      toggleable: true,
      lastUsedAt: last.get("office:editor") ?? null,
      notes: editorOn ? [...(cfg.editor.publicUrl ? [t("privacy:connections.browserAddress", { host: hostOf(cfg.editor.publicUrl) })] : [])] : [t("privacy:connections.notConfigured")],
    });
    const conv = await deps.office.converterFor(cfg).catch(() => null);
    const convUrl = cfg.converter.url ?? (cfg.converter.kind === "auto" || cfg.converter.kind === cfg.editor.kind ? cfg.editor.url : null);
    const convRemote = !!conv?.converter && conv.converter.id !== "local";
    out.push({
      id: "office:converter",
      kind: "office",
      name: conv?.converter ? t("privacy:connections.officeConverterWith", { name: officeConverterLabel(conv.converter.id, lang) }) : t("privacy:connections.officeConverter"),
      host: convRemote && convUrl ? hostOf(convUrl) : null,
      location: convRemote && convUrl ? loc(convUrl) : "local",
      enabled: !connectionDisabled("office:converter"),
      toggleable: true,
      lastUsedAt: last.get("office:converter") ?? null,
      notes: conv?.converter?.id === "local" ? [t("privacy:connections.localLibreOffice")] : conv?.converter ? [] : [conv?.reason ? render(lang, conv.reason) : t("privacy:connections.notConfigured")],
    });

    out.push({
      id: "google",
      kind: "auth",
      name: t("privacy:connections.google"),
      host: GOOGLE_HOSTS.join(", "),
      location: "external",
      enabled: !connectionDisabled("google"),
      toggleable: true,
      lastUsedAt: last.get("google") ?? null,
      notes: deps.googleAuth ? [t("privacy:connections.googleSends")] : [t("privacy:connections.googleNotConfigured")],
    });

    // Online licence activation and nightly refresh (license/online.ts); only once a licence came online.
    const online = onlineState();
    out.push({
      id: LICENSE_CONNECTION,
      kind: "license",
      name: t("privacy:connections.license"),
      host: licensingUrls().map(hostOf).join(", "),
      location: "external",
      enabled: !connectionDisabled(LICENSE_CONNECTION),
      toggleable: true,
      lastUsedAt: last.get(LICENSE_CONNECTION) ?? null,
      notes: [t(online.activated ? "privacy:connections.licenseSends" : "privacy:connections.licenseNotUsed")],
    });

    // New-version notice (updates/check.ts): one GET a day while an administrator has it on, or when "Check for updates" is pressed.
    const updates = await getUpdateState(db);
    out.push({
      id: UPDATES_CONNECTION,
      kind: "updates",
      name: t("privacy:connections.updates"),
      host: hostOf(updateUrl()),
      location: loc(updateUrl()),
      enabled: !connectionDisabled(UPDATES_CONNECTION),
      toggleable: true,
      lastUsedAt: last.get(UPDATES_CONNECTION) ?? null,
      notes: [t(updates.enabled ? "privacy:connections.updatesSends" : "privacy:connections.updatesNotUsed")],
    });

    // One connection per OpenID Connect provider (Administration → Sign-in Security, auth/oidc.ts).
    for (const p of await getOidcProviders(db)) {
      const id = `oidc:${p.id}`;
      out.push({
        id,
        kind: "auth",
        name: t("privacy:connections.oidc", { name: p.name }),
        host: hostOf(p.issuer),
        location: loc(p.issuer),
        enabled: !connectionDisabled(id),
        toggleable: true,
        lastUsedAt: last.get(id) ?? null,
        notes: [t("privacy:connections.oidcSends"), ...(p.enabled ? [] : [t("privacy:connections.oidcProviderOff")])],
      });
    }

    // Connections the installed modules declared (SDK registerPrivacyConnection), e.g. Autodesk.
    for (const c of declared) {
      const seen = hostRows.filter((r) => r.connection === c.id).map((r) => r.host.toLowerCase());
      const hosts = [...new Set([...c.hosts, ...seen])];
      out.push({
        id: c.id,
        kind: "module",
        name: render(lang, c.name),
        host: hosts.join(", "),
        location: hosts.some((h) => isExternalUrl(`https://${h.replace(/^\*\./, "x.")}`)) ? "external" : "local",
        enabled: !connectionDisabled(c.id),
        toggleable: true,
        lastUsedAt: last.get(c.id) ?? null,
        notes: c.description ? [render(lang, c.description)] : [],
      });
    }

    const [tokenCount] = await db
      .select({ n: count() })
      .from(tokens)
      .where(and(eq(tokens.kind, "api"), or(isNull(tokens.expiresAt), gt(tokens.expiresAt, new Date()))));
    out.push({
      id: "mcp",
      kind: "mcp",
      name: t("privacy:connections.mcp"),
      host: null,
      location: "inbound",
      enabled: mcp.enabled,
      toggleable: true,
      lastUsedAt: null,
      notes: [
        mcp.allowWriteTokens ? t("privacy:connections.writeTokensOn") : t("privacy:connections.readOnly"),
        t("privacy:connections.accessTokens", { count: Number(tokenCount?.n ?? 0) }),
        ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : []),
      ],
    });
    out.push({
      id: "ai_queue",
      kind: "ai_queue",
      name: t("privacy:connections.aiQueue"),
      host: null,
      location: "inbound",
      enabled: queue.enabled && !killSwitchOn(),
      toggleable: true,
      lastUsedAt: null,
      notes: [
        ...(queue.allowExternalClients ? [t("privacy:connections.externalClientsAllowed")] : []),
        ...(killSwitchOn() ? [t("privacy:connections.stoppedByKillSwitch")] : []),
      ],
    });
    // Bridges between projects (#207): data of one project shown in another; off by default.
    out.push({
      id: "project_bridges",
      kind: "bridges",
      name: t("privacy:connections.bridges"),
      host: null,
      location: "local",
      enabled: await bridgesEnabled(db),
      toggleable: true,
      lastUsedAt: null,
      notes: [t("privacy:connections.bridgesNotes")],
    });
    // Desktop view (WebDAV, #207): inbound, off by default; saving through it (#307) is a second switch, off by default.
    out.push({
      id: "webdav",
      kind: "webdav",
      name: t("privacy:connections.webdav"),
      host: null,
      location: "inbound",
      enabled: await webdavEnabled(db),
      toggleable: true,
      lastUsedAt: null,
      notes: [t("privacy:connections.webdavNotes"), ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : [])],
    });
    out.push({
      id: "webdav_write",
      kind: "webdav",
      name: t("privacy:connections.webdavWrite"),
      host: null,
      location: "inbound",
      enabled: (await webdavWriteSwitch(db)) && !webdavWriteForcedOff(),
      toggleable: !webdavWriteForcedOff(),
      lastUsedAt: null,
      notes: [
        t("privacy:connections.webdavWriteNotes"),
        ...(webdavWriteForcedOff() ? [t("privacy:connections.webdavWriteForcedOff")] : []),
        ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : []),
      ],
    });
    // Data Connector (OData feed for BI tools, #207): inbound, read-only, off by default.
    out.push({
      id: "odata",
      kind: "odata",
      name: t("privacy:connections.odata"),
      host: null,
      location: "inbound",
      enabled: await odataEnabled(db),
      toggleable: true,
      lastUsedAt: null,
      notes: [t("privacy:connections.odataNotes"), ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : [])],
    });
    // External document links (docs/features/DOCUMENT_SHARING.md): people without an account download with a link.
    const sharing = await getSharingSettings(db);
    const [liveLinks] = await db
      .select({ n: count() })
      .from(shareLinks)
      .where(and(isNull(shareLinks.revokedAt), gt(shareLinks.expiresAt, new Date())));
    out.push({
      id: "share",
      kind: "share",
      name: t("privacy:connections.share"),
      host: null,
      location: "inbound",
      enabled: sharing.externalLinksEnabled && !killSwitchOn(),
      toggleable: false,
      lastUsedAt: null,
      notes: [
        t("privacy:connections.shareLinks", { count: Number(liveLinks?.n ?? 0) }),
        t("privacy:connections.shareManaged"),
        ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : []),
      ],
    });
    try {
      const [o] = await db
        .select({ n: count(), on: sql<number>`count(*) filter (where ${oauthClients.enabled})` })
        .from(oauthClients);
      out.push({
        id: "oauth",
        kind: "oauth",
        name: t("privacy:connections.oauth"),
        host: null,
        location: "inbound",
        enabled: Number(o?.on ?? 0) > 0,
        toggleable: false,
        lastUsedAt: null,
        notes: [
          t("privacy:connections.oauthApps", { count: Number(o?.n ?? 0), enabled: Number(o?.on ?? 0) }),
          t("privacy:connections.oauthManaged"),
          ...(killSwitchOn() ? [t("privacy:connections.suspendedByKillSwitch")] : []),
        ],
      });
    } catch {
      out.push({ id: "oauth", kind: "oauth", name: t("privacy:connections.oauth"), host: null, location: "inbound", enabled: false, toggleable: false, lastUsedAt: null, notes: [t("privacy:connections.comingSoon")] });
    }
    return out;
  }

  api.get("/admin/privacy/connections", async (req) => {
    requireSecurityReader(req);
    return connections(requestLanguage(req));
  });

  api.put<{ Params: { id: string } }>("/admin/privacy/connections/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().min(1).max(120).parse(req.params.id);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const uid = req.user!.id;
    if (id === "mcp") {
      await putSetting(db, "integrations.mcp", { ...(await getMcpSettings(db)), enabled }, uid);
    } else if (id === "ai_queue") {
      await putSetting(db, "ai.taskQueue", { ...(await getStoredAiTaskQueueSettings(db)), enabled }, uid);
    } else if (id === "project_bridges") {
      await setBridgesEnabled(db, enabled, uid);
    } else if (id === "webdav") {
      await setWebdavEnabled(db, enabled, uid);
    } else if (id === "webdav_write") {
      await setWebdavWriteEnabled(db, enabled, uid);
    } else if (id === "odata") {
      await setOdataEnabled(db, enabled, uid);
    } else if (id === "oauth") {
      throw badRequest(msg("privacy:errors.oauthManagedElsewhere"));
    } else {
      // A core connection, a configured AI provider or one a module declared (privacy/connections.ts);
      // an id switched off earlier can always be turned back on.
      const known =
        id === "ai:env" ||
        (AI_PROVIDER_CONNECTION.test(id)
          ? (await getProviders(db)).some((p) => `ai:${p.id}` === id)
          : OIDC_PROVIDER_CONNECTION.test(id)
            ? (await getOidcProviders(db)).some((p) => `oidc:${p.id}` === id)
            : knownConnectionId(id));
      if (!known && !connectionDisabled(id)) throw badRequest(msg("privacy:errors.unknownConnection"));
      await setConnectionEnabled(db, id, enabled, uid);
      if (id.startsWith("office:")) deps.office.resetDiscovery();
    }
    await audit(db, { userId: uid, action: "privacy.connection_updated", details: { id, enabled } });
    return connections(requestLanguage(req));
  });

  // ---- Outbound log --------------------------------------------------------------------------

  function where(q: z.infer<typeof logQuery>): SQL | undefined {
    const c: SQL[] = [];
    if (q.purpose) c.push(like(outboundLog.purpose, `${q.purpose.replace(/[\\%_]/g, "\\$&")}%`));
    if (q.host) c.push(eq(outboundLog.host, q.host));
    if (q.from) c.push(gte(outboundLog.at, new Date(`${q.from}T00:00:00`)));
    if (q.to) c.push(lte(outboundLog.at, new Date(`${q.to}T23:59:59.999`)));
    if (q.blocked) c.push(eq(outboundLog.blocked, q.blocked === "true"));
    return c.length ? and(...c) : undefined;
  }

  async function rows(q: z.infer<typeof logQuery>, limit: number, offset: number): Promise<OutboundLogRowDto[]> {
    const list = await db
      .select({ l: outboundLog, userName: users.name, projectCode: projects.code })
      .from(outboundLog)
      .leftJoin(users, eq(users.id, outboundLog.userId))
      .leftJoin(projects, eq(projects.id, outboundLog.projectId))
      .where(where(q))
      .orderBy(desc(outboundLog.at))
      .limit(limit)
      .offset(offset);
    return list.map(({ l, userName, projectCode }) => ({
      id: l.id,
      at: new Date(l.at).toISOString(),
      purpose: l.purpose,
      connection: l.connection,
      host: l.host,
      method: l.method,
      local: l.local,
      blocked: l.blocked,
      bytesOut: l.bytesOut,
      bytesIn: l.bytesIn,
      status: l.status,
      error: l.error,
      durationMs: l.durationMs,
      userName: userName ?? null,
      projectCode: projectCode ?? null,
      details: l.details ?? null,
    }));
  }

  api.get("/admin/privacy/outbound", async (req) => {
    requireSecurityReader(req);
    const q = logQuery.parse(req.query);
    const [list, [total], purposes, hosts] = await Promise.all([
      rows(q, q.limit, q.offset),
      db.select({ n: count() }).from(outboundLog).where(where(q)),
      db.selectDistinct({ v: outboundLog.purpose }).from(outboundLog).orderBy(asc(outboundLog.purpose)),
      db.selectDistinct({ v: outboundLog.host }).from(outboundLog).orderBy(asc(outboundLog.host)),
    ]);
    return { rows: list, total: Number(total?.n ?? 0), purposes: purposes.map((p) => p.v), hosts: hosts.map((h) => h.v) };
  });

  api.get("/admin/privacy/outbound.csv", async (req, reply) => {
    requireSecurityReader(req);
    const q = logQuery.parse(req.query);
    const list = await rows(q, 10_000, 0);
    const t = tReq(req);
    const columns = ["time", "purpose", "connection", "host", "method", "location", "blocked", "bytesOut", "bytesIn", "status", "error", "duration", "user", "project", "details"] as const;
    const header = columns.map((c) => t(`privacy:csv.columns.${c}`));
    const csv = toCsv(
      header,
      list.map((r) => [
        r.at,
        r.purpose,
        r.connection ?? "",
        r.host,
        r.method,
        r.local ? t("privacy:csv.local") : t("privacy:csv.external"),
        r.blocked ? t("privacy:csv.yes") : t("privacy:csv.no"),
        r.bytesOut ?? "",
        r.bytesIn ?? "",
        r.status ?? "",
        r.error ?? "",
        r.durationMs ?? "",
        r.userName ?? "",
        r.projectCode ?? "",
        r.details ? JSON.stringify(r.details) : "",
      ]),
    );
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="${t("privacy:csv.fileName")}"`);
    return reply.send(csv);
  });

  // ---- Disposal record (retention job, privacy/retention.ts) ----------------------------------

  api.get("/admin/privacy/disposals.csv", async (req, reply) => {
    requireSecurityReader(req);
    const q = z.object({ from: ymd.optional(), to: ymd.optional(), lang: z.string().max(10).optional() }).parse(req.query);
    const t = q.lang ? tFor(q.lang) : tReq(req);
    const list = await disposalRows(db, {
      from: q.from ? new Date(`${q.from}T00:00:00Z`) : undefined,
      to: q.to ? new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000) : undefined,
    });
    const columns = ["time", "run", "category", "description", "count", "oldest", "newest", "basis", "method", "details"] as const;
    const csv = toCsv(
      columns.map((c) => t(`privacy:disposal.columns.${c}`)),
      list.map((r) => [
        r.at.toISOString(),
        r.runId,
        r.category,
        t(`privacy:disposal.categories.${r.category as DisposalCategory}`),
        r.count,
        r.oldest?.toISOString() ?? "",
        r.newest?.toISOString() ?? "",
        r.basis,
        t(`privacy:disposal.methods.${r.method === "delete+storage" ? "deleteStorage" : "delete"}`),
        r.details ? JSON.stringify(r.details) : "",
      ]),
    );
    await audit(db, { userId: req.user!.id, action: "privacy.disposals_exported", details: { from: q.from, to: q.to, rows: list.length } });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="${t("privacy:disposal.fileName")}"`);
    return reply.send(csv);
  });
}
