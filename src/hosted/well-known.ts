import { resourceMetadata } from "@/hosted/mcp.ts";

const RESOURCE = /^\/\.well-known\/oauth-protected-resource\/([^/]+)\/mcp$/;

/** serverMetadata describes this Worker as the authorization server MCP clients sign in through (RFC 8414). */
export function serverMetadata(origin: string): Response {
  return Response.json({
    issuer: origin,
    authorization_endpoint: `${origin}/auth/mcp/authorize`,
    token_endpoint: `${origin}/auth/mcp/token`,
    registration_endpoint: `${origin}/auth/mcp/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  });
}

/** wellKnown answers the OAuth discovery documents MCP clients read before sign-in, or 404. */
export function wellKnown(request: Request, orgs: Set<string>): Response {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
    return serverMetadata(url.origin);
  }
  const org = RESOURCE.exec(url.pathname)?.[1]?.toLowerCase();
  if (request.method === "GET" && org && orgs.has(org)) return resourceMetadata(url.origin, org);
  return Response.json({ error: "not found" }, { status: 404 });
}
