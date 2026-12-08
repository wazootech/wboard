import { presenceFor } from "@/commands/claim.ts";
import { findNext } from "@/commands/next.ts";
import { McpHandler, serveStdio } from "@/mcp/protocol.ts";
import { createTools } from "@/mcp/tools.ts";
import type { PresenceClient } from "@/presence/client.ts";

/** VERSION is the version the MCP server reports. */
export const VERSION = "0.1.0";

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
  });
  handler = new McpHandler(tools, VERSION);
  await serveStdio(handler);
}
