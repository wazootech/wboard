import { suggestNext } from "@/core/next.ts";
import type { Fetch } from "@/github/client.ts";
import { boardConfig } from "@/hosted/board-config.ts";
import type { McpGrant } from "@/hosted/mcp-tokens.ts";
import { lastSnapshot, requestTasks } from "@/hosted/tasks.ts";
import type { Tool } from "@/mcp/protocol.ts";
import { createTools, type Names } from "@/mcp/tools.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** ToolHost is where the hosted tools reach the org's presence and the person's task cache. */
export interface ToolHost {
  presence: (org: string) => PresenceStub;
  boards: (org: string, login: string) => PresenceStub;
  fetch: Fetch;
}

/** HttpSession is the presence session an MCP session claims as, and the harness and agent named when it began. */
export interface HttpSession {
  id: string;
  names: Names;
}

// Presence accepts session names of this shape; see src/presence/input.ts.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/;

/**
 * newSessionId names an MCP session after the harness and agent its client named at `initialize`, plus a random part.
 * The connector keeps no session state: later requests echo this ID, and `readSession` reads the names back from it.
 */
export function newSessionId(names: { harness: string; agent: string }): string {
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const clean = (part: string) => (PART.test(part) ? part : "mcp");
  return `${clean(names.harness)}:${clean(names.agent)}:${random}`;
}

/** readSession reads an `Mcp-Session-Id` header. A missing or foreign ID still works, with no names. */
export function readSession(header: string | null): HttpSession {
  if (!header || !NAME.test(header)) return { id: "mcp-http", names: {} };
  const [harness, agent, random] = header.split(":");
  if (!harness || !agent || !random || !PART.test(harness) || !PART.test(agent)) return { id: header, names: {} };
  return { id: header, names: { harness, agent } };
}

/**
 * hostedTools are the MCP tools for one person over HTTP: the same definitions `wboard mcp` serves, reaching the org's
 * PresenceObject and the person's BoardObject with their own GitHub token. Presence verifies that token itself and
 * records the login GitHub names, so no argument can claim for someone else.
 */
export function hostedTools(grant: McpGrant, session: HttpSession, host: ToolHost): Tool[] {
  const { org, accessToken } = grant;
  const stub = host.presence(org);
  const toPresence: Fetch = (input, init) => {
    const request = new Request(input, init);
    request.headers.set(ORG_HEADER, org);
    return stub.fetch(request);
  };
  const presence = createPresenceClient("https://presence.internal", accessToken, toPresence);
  const messages = createMessageClient("https://presence.internal", accessToken, session.id, toPresence);
  const next = async (limit: number) => {
    const config = await boardConfig(org, accessToken, host.fetch);
    const board = host.boards(org, grant.login.toLowerCase());
    const [snapshot, records] = await Promise.all([
      requestTasks(board, accessToken, config).then(lastSnapshot),
      presence.list(),
    ]);
    return suggestNext(snapshot.tasks, new Set(records.map((record) => record.task)), grant.login, limit);
  };
  const { id, names } = session;
  return createTools({
    presence: () => presence,
    messages: () => messages,
    note: (line) => console.warn(line),
    next,
    client: () => ({}),
    session: id,
    names,
  });
}
