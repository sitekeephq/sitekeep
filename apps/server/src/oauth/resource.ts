/**
 * RFC 8707 resource indicators and the hosted MCP endpoint as an OAuth protected resource
 * (RFC 9728, MCP authorization 2025-06-18). Resources this server accepts:
 *   <public origin>/mcp   the MCP endpoint: tokens carry only the MCP scopes and work only there
 *   <public origin>       the whole server (a client that read the root protected resource metadata)
 * The origin is the public address (CDE_PUBLIC_URL / PUBLIC_URL), else the request's (config.ts).
 */
import { MCP_OAUTH_SCOPES, normalizeOAuthScopes, type OAuthScope } from "@sitekeep/shared";

export const MCP_PATH = "/mcp";

export function mcpResourceUrl(base: string): string {
  return `${base}${MCP_PATH}`;
}

export function mcpResourceMetadataUrl(base: string): string {
  return `${base}/.well-known/oauth-protected-resource${MCP_PATH}`;
}

/** Comparable form of a resource URL: no trailing slash (URL already lower-cases scheme and host). */
function canonical(value: string): string | null {
  try {
    const u = new URL(value);
    if (u.hash || u.username || u.password || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return null;
  }
}

export type ResourceCheck =
  | { ok: true; resource: string | null; mcp: boolean }
  | { ok: false; description: string };

/** The resource parameter of an authorization or token request (absent = no binding). */
export function checkResource(value: string | undefined, base: string): ResourceCheck {
  if (value === undefined || value === "") return { ok: true, resource: null, mcp: false };
  const got = canonical(value);
  const root = canonical(base);
  const mcp = canonical(mcpResourceUrl(base));
  if (got && got === mcp) return { ok: true, resource: mcp, mcp: true };
  if (got && got === root) return { ok: true, resource: root, mcp: false };
  return { ok: false, description: `Unknown resource. Supported: ${mcpResourceUrl(base)}, ${base}.` };
}

/** True when a stored resource is the MCP endpoint of this server. */
export function isMcpResource(resource: string | null | undefined, base: string): boolean {
  return !!resource && resource === canonical(mcpResourceUrl(base));
}

/** A token for this resource may be used at /mcp: not bound, bound to /mcp or to the whole server. */
export function resourceAllowsMcp(resource: string | null | undefined, base: string): boolean {
  return !resource || resource === canonical(mcpResourceUrl(base)) || resource === canonical(base);
}

/**
 * Scopes a grant for the MCP resource keeps: only mcp:read / mcp:write. Without write access
 * (integrations.mcp.allowWriteTokens off) mcp:write becomes mcp:read, so the consent page shows
 * what the connector will really be able to do.
 */
export function scopesForResource(scopes: readonly OAuthScope[], mcp: boolean, allowMcpWrite: boolean): OAuthScope[] {
  const kept = mcp ? scopes.filter((s) => (MCP_OAUTH_SCOPES as readonly string[]).includes(s)) : scopes;
  return normalizeOAuthScopes(kept.map((s): OAuthScope => (s === "mcp:write" && !allowMcpWrite ? "mcp:read" : s)));
}
