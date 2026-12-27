/**
 * Who may use the hosted MCP endpoint (/mcp, AI module) and the challenge it sends otherwise
 * (MCP authorization 2025-06-18, RFC 9728 §5.1, RFC 6750 §3):
 *   - personal API tokens (kind "api"), as before: read or write by the token's scope;
 *   - OAuth access tokens (kind "oauth") with mcp:read / mcp:write, bound to no resource, to /mcp
 *     or to the whole server (Claude custom connectors, dynamic client registration).
 * A missing or unknown token gets 401 with `resource_metadata`, so clients can find the
 * authorization server; an OAuth token without an MCP scope gets 403 insufficient_scope.
 */
import type { FastifyRequest } from "fastify";
import { MCP_OAUTH_SCOPES, oauthMcpAccess } from "@sitekeep/shared";
import { publicBaseUrl, type ResolvedOAuthOptions } from "./config.js";
import { mcpResourceMetadataUrl, resourceAllowsMcp } from "./resource.js";

export type McpAuthorization =
  | { ok: true; access: "read" | "write"; via: "api" | "oauth" }
  | { ok: false; status: 401 | 403; wwwAuthenticate: string };

export function mcpAuthorize(opts: ResolvedOAuthOptions, req: FastifyRequest): McpAuthorization {
  const base = publicBaseUrl(opts, req);
  const challenge = (status: 401 | 403, error?: "invalid_token" | "insufficient_scope"): McpAuthorization => ({
    ok: false,
    status,
    wwwAuthenticate: [
      'Bearer realm="SiteKeep"',
      `resource_metadata="${mcpResourceMetadataUrl(base)}"`,
      ...(error ? [`error="${error}"`] : []),
      ...(error === "insufficient_scope" ? [`scope="${MCP_OAUTH_SCOPES.join(" ")}"`] : []),
    ].join(", "),
  });
  const token = req.user?.token;
  const bearer = /^Bearer\s/i.test(req.headers.authorization ?? "");
  if (!token || token.kind === "session") return challenge(401, bearer ? "invalid_token" : undefined);
  if (token.kind === "api") return { ok: true, access: token.scope, via: "api" };
  if (!resourceAllowsMcp(token.oauthResource, base)) return challenge(401, "invalid_token");
  const access = oauthMcpAccess(token.oauthScopes ?? []);
  return access ? { ok: true, access, via: "oauth" } : challenge(403, "insufficient_scope");
}
