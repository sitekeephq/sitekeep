/**
 * POST /oauth2/register: dynamic client registration (RFC 7591) for MCP clients such as Claude
 * (claude.ai, the mobile apps, Claude Desktop). Only public clients: no secret
 * (token_endpoint_auth_method "none"), PKCE S256 required at /oauth2/authorize, the MCP scopes
 * only, https redirect URIs or http on loopback. Governed by integrations.mcp.allowClientRegistration;
 * registrations are counted per client IP (FailureLimiter) and audited ("oauth.client_registered").
 * Registered clients appear in Yönetim → OAuth Uygulamaları (marked as self-registered), where an
 * administrator can disable or delete them like any other client.
 */
import { randomBytes } from "node:crypto";
import { and, eq, lt, notExists } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { MCP_OAUTH_SCOPES, normalizeOAuthScopes, parseOAuthScopes, type OAuthScope } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { getMcpSettings } from "../ai/settings.js";
import { audit } from "../core/platform/audit.js";
import { oauthClients, oauthConsents } from "../db/schema.js";
import { setOpenCdeCors } from "./cors.js";
import { REGISTRATION_PATH } from "./discovery.js";
import { FailureLimiter } from "./rate-limit.js";
import { isLoopbackUri, redirectUriProblem } from "./redirect.js";
import { DEFAULT_LANGUAGE } from "../i18n/index.js";

/** Self-registered clients nobody approved within this time are removed at the next registration. */
const UNUSED_CLIENT_DAYS = 7;
const MAX_REDIRECT_URIS = 10;

class RegistrationError extends Error {
  constructor(
    readonly error: "invalid_redirect_uri" | "invalid_client_metadata",
    readonly description: string,
  ) {
    super(description);
  }
}

/** https, or http on 127.0.0.1 / localhost / [::1] (desktop clients); no app schemes, no fragments. */
export function registrationRedirectProblem(uri: unknown): string | null {
  if (typeof uri !== "string" || !uri) return "redirect_uris must be non-empty strings.";
  const problem = redirectUriProblem(uri, DEFAULT_LANGUAGE);
  if (problem) return problem;
  const u = new URL(uri);
  if (u.protocol === "https:" || isLoopbackUri(u)) return null;
  return `Only https redirect URIs (or http on localhost) can be registered: ${uri}`;
}

interface ClientMetadata {
  name: string;
  redirectUris: string[];
  scopes: OAuthScope[];
}

function parseMetadata(body: unknown): ClientMetadata {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new RegistrationError("invalid_client_metadata", "The request body must be a JSON object.");
  const b = body as Record<string, unknown>;

  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || !uris.length) throw new RegistrationError("invalid_redirect_uri", "redirect_uris is required.");
  if (uris.length > MAX_REDIRECT_URIS) throw new RegistrationError("invalid_redirect_uri", `At most ${MAX_REDIRECT_URIS} redirect URIs.`);
  for (const uri of uris) {
    const problem = registrationRedirectProblem(uri);
    if (problem) throw new RegistrationError("invalid_redirect_uri", problem);
  }

  const method = b.token_endpoint_auth_method;
  if (method !== undefined && method !== "none")
    throw new RegistrationError("invalid_client_metadata", "Only public clients can register: token_endpoint_auth_method must be \"none\".");
  const grants = b.grant_types;
  if (grants !== undefined) {
    if (!Array.isArray(grants) || grants.some((g) => g !== "authorization_code" && g !== "refresh_token") || !grants.includes("authorization_code"))
      throw new RegistrationError("invalid_client_metadata", "grant_types: authorization_code (and refresh_token) only.");
  }
  const responses = b.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || responses.some((r) => r !== "code")))
    throw new RegistrationError("invalid_client_metadata", "response_types: code only.");

  const rawName = typeof b.client_name === "string" ? b.client_name : "";
  // eslint-disable-next-line no-control-regex
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "MCP Client";

  // Only the MCP scopes; other requested values are dropped (RFC 7591 §2: the server may replace them).
  const asked = normalizeOAuthScopes(parseOAuthScopes(typeof b.scope === "string" ? b.scope : "")).filter((s) =>
    (MCP_OAUTH_SCOPES as readonly string[]).includes(s),
  );
  return { name, redirectUris: [...new Set(uris as string[])], scopes: asked.length ? asked : [...MCP_OAUTH_SCOPES] };
}

export async function registrationRoutes(app: FastifyInstance, deps: ResolvedDeps) {
  const { db, oauth: opts } = deps;
  const limiter = new FailureLimiter(opts.registrationLimit, opts.registrationWindowMs);

  const send = (reply: FastifyReply, status: number, body: object) => {
    setOpenCdeCors(reply);
    return reply.status(status).header("Cache-Control", "no-store").header("Pragma", "no-cache").send(body);
  };

  app.options(REGISTRATION_PATH, async (_req, reply) => {
    setOpenCdeCors(reply);
    return reply.status(204).send();
  });

  app.post(REGISTRATION_PATH, { bodyLimit: 64 * 1024 }, async (req, reply) => {
    if (!(await getMcpSettings(db)).allowClientRegistration)
      return send(reply, 403, { error: "access_denied", error_description: "Dynamic client registration is turned off on this server." });
    const wait = limiter.retryAfter(req.ip);
    if (wait) {
      reply.header("Retry-After", String(wait));
      return send(reply, 429, { error: "temporarily_unavailable", error_description: "Too many registrations. Try again later." });
    }
    // Every attempt counts: registration creates a database row without signing in.
    limiter.fail(req.ip);

    let meta: ClientMetadata;
    try {
      meta = parseMetadata(req.body);
    } catch (err) {
      if (!(err instanceof RegistrationError)) throw err;
      await audit(db, { action: "oauth.register_failed", details: { error: err.error, reason: err.description.slice(0, 300), ip: req.ip } });
      return send(reply, 400, { error: err.error, error_description: err.description });
    }

    // Registrations nobody ever approved go after a week (abandoned or probing clients).
    await db
      .delete(oauthClients)
      .where(
        and(
          eq(oauthClients.dynamic, true),
          lt(oauthClients.createdAt, new Date(Date.now() - UNUSED_CLIENT_DAYS * 86400_000)),
          notExists(db.select({ one: oauthConsents.clientId }).from(oauthConsents).where(eq(oauthConsents.clientId, oauthClients.id))),
        ),
      );

    const [row] = await db
      .insert(oauthClients)
      .values({
        clientId: `mcp-${randomBytes(12).toString("hex")}`,
        name: meta.name,
        type: "public",
        redirectUris: meta.redirectUris,
        scopes: meta.scopes,
        dynamic: true,
      })
      .returning();
    await audit(db, {
      action: "oauth.client_registered",
      targetType: "oauth_client",
      targetId: row!.id,
      details: { clientId: row!.clientId, name: row!.name, redirectUris: row!.redirectUris, scopes: row!.scopes, ip: req.ip },
    });
    return send(reply, 201, {
      client_id: row!.clientId,
      client_id_issued_at: Math.floor(row!.createdAt.getTime() / 1000),
      client_name: row!.name,
      redirect_uris: row!.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: row!.scopes.join(" "),
    });
  });
}
