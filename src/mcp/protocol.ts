import { readLines } from "@/mcp/lines.ts";
// The build copies the version in, so the built package and the Worker report it too.
import { version } from "@/../package.json";

/** Tool is one MCP tool: its listing, and the function that runs it and returns text. */
export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<string>;
}

/** ClientInfo is who connected, from `initialize`. wboard uses its name to tell harnesses apart. */
export interface ClientInfo {
  name?: string;
  version?: string;
}

/** RpcMessage is one JSON-RPC 2.0 request or notification. */
export interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const PROTOCOL_VERSION = "2025-06-18";

/** VERSION is the version the MCP server reports, over stdio and HTTP alike. */
export const VERSION: string = version;

const reply = (id: RpcMessage["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: RpcMessage["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/** McpHandler answers MCP messages for a fixed set of tools. */
export class McpHandler {
  client: ClientInfo = {};

  constructor(
    private readonly tools: Tool[],
    private readonly version: string,
    /** words is what a failed tool says. A local server says the error itself: it is the caller's own machine. */
    private readonly words = (error: unknown) => (error instanceof Error ? error.message : String(error)),
  ) {}

  private async call(params: Record<string, unknown> = {}) {
    const tool = this.tools.find((item) => item.name === params.name);
    if (!tool) return { content: [{ type: "text", text: `unknown tool: ${String(params.name)}` }], isError: true };
    const args = typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {};
    try {
      return { content: [{ type: "text", text: await tool.run(args as Record<string, unknown>) }] };
    } catch (error) {
      return { content: [{ type: "text", text: this.words(error) }], isError: true };
    }
  }

  /** handle answers one message, or returns undefined for a notification. */
  async handle(message: RpcMessage): Promise<object | undefined> {
    if (message.id === undefined || message.id === null) return undefined;
    const { id, method, params = {} } = message;
    if (method === "initialize") {
      this.client = (params.clientInfo as ClientInfo | undefined) ?? {};
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION;
      return reply(id, {
        protocolVersion: asked,
        capabilities: { tools: {} },
        serverInfo: { name: "wboard", version: this.version },
      });
    }
    if (method === "ping") return reply(id, {});
    if (method === "tools/list") {
      return reply(id, {
        tools: this.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    }
    if (method === "tools/call") return reply(id, await this.call(params));
    return fail(id, -32601, `method not found: ${String(method)}`);
  }
}

/** serveStdio reads newline-delimited JSON-RPC from stdin and writes answers to stdout until stdin closes. */
export async function serveStdio(handler: McpHandler): Promise<void> {
  for await (const line of readLines(process.stdin)) {
    if (!line.trim()) continue;
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      process.stdout.write(`${JSON.stringify(fail(null, -32700, "parse error"))}\n`);
      continue;
    }
    const answer = await handler.handle(message);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}
