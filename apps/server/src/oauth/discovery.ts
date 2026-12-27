/**
 * OAuth discovery for MCP clients (MCP authorization 2025-06-18):
 *   GET /.well-known/oauth-authorization-server         RFC 8414 authorization server metadata
 *   GET /.well-known/oauth-protected-resource/mcp       RFC 9728 metadata of the MCP endpoint
 *   GET /.well-known/oauth-protected-resource           RFC 9728 metadata of the whole server
 * Every URL is built from the public address (CDE_PUBLIC_URL / PUBLIC_URL; config.ts). Other
 * /.well-known/* paths answer a JSON 404 instead of the web app (security.txt has its own route).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MCP_OAUTH_SCOPES, OAUTH_SCOPES } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { getMcpSettings } from "../ai/settings.js";
import { oauthEndpoints, publicBaseUrl } from "./config.js";
import { setOpenCdeCors } from "./cors.js";
import { mcpResourceUrl } from "./resource.js";
import { msg, render, requestLanguage } from "../i18n/index.js";

export const REGISTRATION_PATH = "/oauth2/register";

export async function discoveryRoutes(app: FastifyInstance, deps: ResolvedDeps) {
  const { db, oauth: opts } = deps;

  const json = (reply: FastifyReply) => {
    setOpenCdeCors(reply);
    return reply.header("Cache-Control", "no-cache");
  };

  app.get("/.well-known/oauth-authorization-server", async (req, reply) => {
    json(reply);
    const base = publicBaseUrl(opts, req);
    const e = oauthEndpoints(opts, req);
    const registration = (await getMcpSettings(db)).allowClientRegistration;
    const clientAuth = ["none", "client_secret_basic", "client_secret_post"];
    return {
      issuer: base,
      authorization_endpoint: e.authUrl,
      token_endpoint: e.tokenUrl,
      revocation_endpoint: e.revokeUrl,
      // Only while the administrator allows it (integrations.mcp.allowClientRegistration).
      ...(registration && { registration_endpoint: `${base}${REGISTRATION_PATH}` }),
      scopes_supported: [...OAUTH_SCOPES],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: clientAuth,
      revocation_endpoint_auth_methods_supported: clientAuth,
    };
  });

  const resourceMetadata = (req: FastifyRequest, resource: (base: string) => string) => {
    const base = publicBaseUrl(opts, req);
    return {
      resource: resource(base),
      authorization_servers: [base],
      // MCP clients ask for what is listed here; the whole-server document lists the same, so a
      // client that reads it gets an MCP grant too.
      scopes_supported: [...MCP_OAUTH_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: "SiteKeep",
    };
  };

  app.get("/.well-known/oauth-protected-resource/mcp", async (req, reply) => {
    json(reply);
    return resourceMetadata(req, mcpResourceUrl);
  });

  app.get("/.well-known/oauth-protected-resource", async (req, reply) => {
    json(reply);
    return resourceMetadata(req, (base) => base);
  });

  app.options("/.well-known/*", async (_req, reply) => {
    setOpenCdeCors(reply);
    return reply.status(204).send();
  });

  // Unknown discovery documents (openid-configuration, oauth-authorization-server/mcp …): a JSON
  // 404, not the web app, so clients fall back cleanly.
  app.route({
    method: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    url: "/.well-known/*",
    handler: async (req, reply) => {
      json(reply);
      return reply.status(404).send({ error: "not_found", message: render(requestLanguage(req), msg("errors:routeNotFound")) });
    },
  });
}
