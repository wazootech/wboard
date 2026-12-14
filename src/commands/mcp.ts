import { machineName, presenceFor } from "@/commands/claim.ts";
import { findNext } from "@/commands/next.ts";
import { McpHandler, serveStdio, VERSION } from "@/mcp/protocol.ts";
import { createTools } from "@/mcp/tools.ts";
import type { PresenceClient } from "@/presence/client.ts";

/**
 * mcp runs wboard as an MCP server on stdio until stdin closes. The session is WBOARD_SESSION when a runner set it,
 * else one per server process, which is one per harness session.
 */
export async function mcp(options: { config?: string }): Promise<void> {
  let client: PresenceClient | undefined;
  let handler: McpHandler | undefined;
  const tools = createTools({
    presence: () => (client ??= presenceFor(options.config).client),
    next: (limit) => findNext(options.config, limit),
    client: () => handler?.client ?? {},
    session: process.env.WBOARD_SESSION ?? `mcp-${process.pid}-${Date.now().toString(36)}`,
    names: { harness: process.env.WBOARD_HARNESS, agent: process.env.WBOARD_AGENT },
    machine: machineName(),
  });
  handler = new McpHandler(tools, VERSION);
  await serveStdio(handler);
}
