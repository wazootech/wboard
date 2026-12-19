import { CLOUD_HARNESS } from "@/backend/records.ts";
import type { McpDeps } from "@/hosted/mcp.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import type { Tool } from "@/mcp/protocol.ts";
import { createTools } from "@/mcp/tools.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { forwardAsSession, sessionFetch } from "@/worker/as-session.ts";
import { openSessionToken } from "@/worker/session-token.ts";

/** SESSION_TOOLS are the tools a session token gets: claim and update for its own task, and the four messaging tools. */
// TODO(#329): drop wboard_sessions after one release
export const SESSION_TOOLS: ReadonlySet<string> = new Set([
  "wboard_claim",
  "wboard_update",
  "wboard_runs",
  "wboard_sessions",
  "wboard_send",
  "wboard_inbox",
  "wboard_ack",
]);

const BASE = "https://presence.internal";

/**
 * sessionTools opens a session token for `org` and returns the tools it may use, every call made as that session. It
 * returns undefined for a token that does not open for this org, and a 401 for a session the registry says has ended.
 */
export async function sessionTools(
  org: string,
  token: string,
  app: OAuthApp,
  host: Pick<McpDeps, "presence" | "now">,
): Promise<Tool[] | Response | undefined> {
  const claim = await openSessionToken(app.sessionKey, token, host.now());
  if (!claim || claim.org !== org) return undefined;
  const stub = host.presence(org);
  const check = await forwardAsSession(stub, org, claim, "/check", { method: "GET" });
  if (check.status !== 204) return Response.json({ error: "this session has ended" }, { status: 401 });
  const fetcher = sessionFetch(stub, org, claim);
  // The inner APIs ignore this token: the PresenceObject trusts the claim the Worker forwards with each call.
  const presence = createPresenceClient(BASE, "session", fetcher);
  const messages = createMessageClient(BASE, "session", claim.session, fetcher);
  const tools = createTools({
    presence: () => presence,
    messages: () => messages,
    note: (line) => console.warn(line),
    next: async () => [],
    client: () => ({}),
    session: claim.session,
    names: { harness: CLOUD_HARNESS, agent: "claude" },
    machine: "cloud",
  });
  return tools.filter((tool) => SESSION_TOOLS.has(tool.name));
}
