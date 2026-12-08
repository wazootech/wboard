import { holdInput, type HoldOptions } from "@/commands/claim.ts";
import { formatSuggestions } from "@/commands/next.ts";
import type { Suggestion } from "@/core/next.ts";
import type { ClientInfo, Tool } from "@/mcp/protocol.ts";
import type { PresenceClient } from "@/presence/client.ts";

/** ToolDeps is what the MCP tools reach: presence, suggestions, and who connected. */
export interface ToolDeps {
  presence: () => PresenceClient;
  next: (limit: number) => Promise<Suggestion[]>;
  client: () => ClientInfo;
  /** Names this MCP server's session; one MCP server runs per harness session. */
  session: string;
}

/** identify maps the connecting client to a harness and agent name, unless the environment names them. */
export function identify(client: ClientInfo): { harness: string; agent: string } {
  const name = (client.name ?? "").toLowerCase();
  const known = name.includes("claude") ? "claude" : name.includes("codex") ? "codex" : undefined;
  const harness = process.env.WBOARD_HARNESS ?? (known === "claude" ? "claude-code" : (known ?? "mcp"));
  return { harness, agent: process.env.WBOARD_AGENT ?? known ?? "agent" };
}

const TASK = { type: "string", description: "The task, as owner/repo#123" };
const NOTE = { type: "string", description: "One line on what you are doing now" };
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** createTools returns the four wboard tools: next, claim, update, release. */
export function createTools(deps: ToolDeps): Tool[] {
  const hold = (args: Record<string, unknown>, phase: "claimed" | "coding") => {
    const options: HoldOptions = { ...identify(deps.client()), session: deps.session, note: text(args.note) };
    if (args.phase !== undefined) options.phase = text(args.phase);
    return holdInput(text(args.task) ?? "", options, phase);
  };
  return [
    {
      name: "wboard_next",
      description: "Suggest GitHub tasks to pick up next: open, unheld, unassigned or assigned to you, by priority.",
      inputSchema: { type: "object", properties: { limit: { type: "number", minimum: 1, maximum: 20 } } },
      run: async (args) => formatSuggestions(await deps.next(typeof args.limit === "number" ? args.limit : 5)),
    },
    {
      name: "wboard_claim",
      description: "Claim a task on the board before starting work on it, so nobody else takes it.",
      inputSchema: { type: "object", properties: { task: TASK, note: NOTE }, required: ["task"] },
      run: async (args) => `claimed ${(await deps.presence().put(hold(args, "claimed"))).task}`,
    },
    {
      name: "wboard_update",
      description: "Say what you are doing on a claimed task. Call it at each milestone; it also renews the claim.",
      inputSchema: {
        type: "object",
        properties: { task: TASK, note: NOTE, phase: { type: "string", enum: ["claimed", "coding"] } },
        required: ["task", "note"],
      },
      run: async (args) => {
        const record = await deps.presence().put(hold(args, "coding"));
        return `${record.task}: ${record.phase}${record.note ? ` - ${record.note}` : ""}`;
      },
    },
    {
      name: "wboard_release",
      description: "Release a task when you stop working on it, finished or not.",
      inputSchema: { type: "object", properties: { task: TASK }, required: ["task"] },
      run: async (args) => (await deps.presence().release(text(args.task) ?? ""), `released ${text(args.task)}`),
    },
  ];
}
