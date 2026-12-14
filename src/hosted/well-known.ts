import { resourceMetadata } from "@/hosted/mcp.ts";

const RESOURCE = /^\/\.well-known\/oauth-protected-resource\/([^/]+)\/mcp$/;

/** wellKnown answers the OAuth discovery documents MCP clients read before sign-in, or 404. */
export function wellKnown(request: Request, orgs: Set<string>): Response {
  const url = new URL(request.url);
  const org = RESOURCE.exec(url.pathname)?.[1]?.toLowerCase();
  if (request.method === "GET" && org && orgs.has(org)) return resourceMetadata(url.origin, org);
  return Response.json({ error: "not found" }, { status: 404 });
}
