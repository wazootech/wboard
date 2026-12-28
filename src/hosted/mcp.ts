import { INSIDE, ourWords } from "@/backend/our-words.ts";
import { orUnavailable } from "@/presence/unavailable.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { sessionTools } from "@/hosted/mcp-session.ts";
import { type HttpSession, hostedTools, newSessionId, readSession, type ToolHost } from "@/hosted/mcp-tools.ts";
import { openToken } from "@/hosted/mcp-tokens.ts";
import { type ClientInfo, McpHandler, type RpcMessage, type Tool, VERSION } from "@/mcp/protocol.ts";
import { identify } from "@/mcp/tools.ts";
import { bearer, type StillMember, type Verify } from "@/presence/auth.ts";
import { isSessionToken } from "@/worker/session-token.ts";

/** McpDeps is what the hosted connector needs. `app` is a string saying what is missing when sign-in is not set up. */
export interface McpDeps extends ToolHost {
  app: OAuthApp | string;
  verifier: (org: string) => Verify;
  now: () => number;
  /** stillMember checks the pilot behind a run's token (#96). It is unset without the GitHub App. */
  stillMember?: StillMember;
}

/** resourceUrl is the connector's address for an org, which tokens are issued for. */
export const resourceUrl = (origin: string, org: string): string => `${origin}/${org}/mcp`;

/** metadataUrl is where the connector's protected-resource metadata (RFC 9728) lives for an org. */
export const metadataUrl = (origin: string, org: string): string =>
  `${origin}/.well-known/oauth-protected-resource/${org}/mcp`;

/** resourceMetadata says which authorization server issues tokens for an org's connector: this Worker. */
export function resourceMetadata(origin: string, org: string): Response {
  return Response.json({
    resource: resourceUrl(origin, org),
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    resource_name: `wboard (${org})`,
  });
}

/** challenge is the 401 that starts sign-in: it points the client at the metadata, per the MCP authorization spec. */
function challenge(origin: string, org: string, invalid: boolean): Response {
  const error = invalid ? `, error="invalid_token"` : "";
  const headers = { "www-authenticate": `Bearer resource_metadata="${metadataUrl(origin, org)}"${error}` };
  return Response.json({ error: invalid ? "invalid_token" : "sign in with GitHub" }, { status: 401, headers });
}

const rpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });

const clientOf = (message: RpcMessage): ClientInfo => (message.params?.clientInfo as ClientInfo | undefined) ?? {};

/**
 * serveMcp answers `/<org>/mcp` over MCP's streamable HTTP transport, one JSON answer per POST and no SSE stream. Every
 * request needs an access token this Worker issued for this org, and its GitHub account must still be a member: the
 * check runs on each request (cached five minutes), so leaving the org cuts access. A cloud session's token from
 * `issueSessionToken` gets only its own tools instead, as that session, while its pilot is a member.
 */
export async function serveMcp(org: string, request: Request, deps: McpDeps): Promise<Response> {
  const { origin } = new URL(request.url);
  if (typeof deps.app === "string") return Response.json({ error: `not set up: ${deps.app}` }, { status: 503 });
  const token = bearer(request);
  if (token && isSessionToken(token)) {
    // A cloud session's token (#131): its own tools only, and the registry is checked on every request.
    const tools = await sessionTools(org, token, deps.app, deps);
    if (tools === undefined) return challenge(origin, org, true);
    return tools instanceof Response ? tools : answer(request, () => tools);
  }
  const opened = token ? await openToken(deps.app.mcpKey, "access", token, deps.now()) : undefined;
  if (!opened || opened.grant.org !== org) return challenge(origin, org, token !== undefined);
  let login: string | undefined;
  try {
    login = await deps.verifier(org)(opened.grant.accessToken);
  } catch (error) {
    // Not a 401: that would make the client drop a token that may be good.
    return orUnavailable(error);
  }
  if (!login || login.toLowerCase() !== opened.grant.login.toLowerCase()) {
    return Response.json({ error: `only members of the ${org} GitHub org can use this board` }, { status: 403 });
  }
  return answer(request, (session) => hostedTools(opened.grant, session, deps));
}

/** answer handles one JSON-RPC message with the tools `make` returns for the request's MCP session. */
async function answer(request: Request, make: (session: HttpSession) => Tool[]): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const message = (await request.json().catch(() => undefined)) as unknown;
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return rpcError(400, -32700, "send one JSON-RPC message per request");
  }
  const rpc = message as RpcMessage;
  const fresh = rpc.method === "initialize" ? newSessionId(identify(clientOf(rpc))) : undefined;
  const session = readSession(fresh ?? request.headers.get("mcp-session-id"));
  const words = (error: unknown) => ourWords(error, INSIDE);
  const reply = await new McpHandler(make(session), VERSION, words).handle(rpc);
  if (!reply) return new Response(null, { status: 202 });
  return Response.json(reply, { headers: fresh ? { "mcp-session-id": fresh } : {} });
}
