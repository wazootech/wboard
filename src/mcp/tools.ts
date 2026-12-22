import type { Suggestion } from "@/core/next.ts";
import { holdBody, type HoldFields } from "@/core/hold.ts";
import { createMessageTools, waitingHint } from "@/mcp/message-tools.ts";
import type { ClientInfo, Tool } from "@/mcp/protocol.ts";
import { formatSuggestions } from "@/output/render.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { MessageClient } from "@/presence/messages.ts";

/** Names are a harness and agent name. Either one, when set, wins over what the client's name suggests. */
export interface Names {
  harness?: string;
  agent?: string;
}

/**
 * ToolDeps is what the MCP tools reach: presence, suggestions, and who connected. The stdio server and the hosted
 * connector each fill it in; the tools are the same code for both.
 */
export interface ToolDeps {
  presence: () => PresenceClient;
  next: (limit: number) => Promise<Suggestion[]>;
  client: () => ClientInfo;
  /** Names this MCP server's session; one MCP server runs per harness session. */
  session: string;
  /** names overrides the harness and agent, such as from WBOARD_HARNESS and WBOARD_AGENT on stdio. */
  names?: Names;
  /** machine is the computer the session runs on, when the server knows it. */
  machine?: string;
  /** messages reaches the org's messages as this session. Without it, the messaging tools are left out. */
  messages?: () => MessageClient;
  /** note writes the line for a use of a deprecated tool name; it defaults to stderr. The Worker passes console.warn. */
  note?: (line: string) => void;
}

/** identify maps the connecting client to a harness and agent name, unless `names` gives them. */
export function identify(client: ClientInfo, names: Names = {}): { harness: string; agent: string } {
  const name = (client.name ?? "").toLowerCase();
  const known = name.includes("claude") ? "claude" : name.includes("codex") ? "codex" : undefined;
  const harness = names.harness ?? (known === "claude" ? "claude-code" : (known ?? "mcp"));
  return { harness, agent: names.agent ?? known ?? "agent" };
}

const TASK = { type: "string", description: "The work item, as owner/repo#123" };
const NOTE = { type: "string", description: "One line on what you are doing now" };
const SESSION = { type: "string", description: "The run to release, if you hold the item more than once; else omit" };
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/**
 * createTools returns the wboard tools: next, claim, update, release, and, with `messages`, sessions, send, inbox, and
 * ack. Claim and update say when messages are waiting.
 */
export function createTools(deps: ToolDeps): Tool[] {
  // A hint that cannot be read, such as from a server with no message API, never fails the claim.
  // Not Promise.try, which Node 22 lacks.
  const hint = async () => {
    try {
      return deps.messages ? await waitingHint(deps.messages()) : "";
    } catch {
      return "";
    }
  };
  const hold = (args: Record<string, unknown>, defaultActivity: "claimed" | "coding") => {
    const who = identify(deps.client(), deps.names);
    const fields: HoldFields = { ...who, session: deps.session, machine: deps.machine, note: text(args.note) };
    // `phase` is the old name of `activity`.
    if (args.phase !== undefined) console.error("wboard: phase is now activity; phase still works for one release");
    const activity = args.activity ?? args.phase;
    if (activity !== undefined) fields.activity = text(activity);
    return holdBody(text(args.task) ?? "", fields, defaultActivity);
  };
  return [
    {
      name: "wboard_next",
      description:
        "Suggest GitHub work items to pick up next: open, unheld, unassigned or assigned to you, by priority.",
      inputSchema: { type: "object", properties: { limit: { type: "number", minimum: 1, maximum: 20 } } },
      run: async (args) => formatSuggestions(await deps.next(typeof args.limit === "number" ? args.limit : 5)),
    },
    {
      name: "wboard_claim",
      description: "Claim a work item on the board before starting work on it, so nobody else takes it.",
      inputSchema: { type: "object", properties: { task: TASK, note: NOTE }, required: ["task"] },
      run: async (args) => `claimed ${(await deps.presence().put(hold(args, "claimed"))).task}${await hint()}`,
    },
    {
      name: "wboard_update",
      description:
        "Say what you are doing on a claimed work item. Call it at each milestone; it also renews the claim.",
      inputSchema: {
        type: "object",
        properties: { task: TASK, note: NOTE, activity: { type: "string", enum: ["claimed", "coding"] } },
        required: ["task", "note"],
      },
      run: async (args) => {
        const record = await deps.presence().put(hold(args, "coding"));
        return `${record.task}: ${record.activity}${record.note ? ` - ${record.note}` : ""}${await hint()}`;
      },
    },
    {
      name: "wboard_release",
      description: "Release a work item when you stop working on it, finished or not.",
      inputSchema: { type: "object", properties: { task: TASK, session: SESSION }, required: ["task"] },
      run: async (args) => (
        await deps.presence().release(text(args.task) ?? "", text(args.session) ?? deps.session),
        `released ${text(args.task)}`
      ),
    },
    ...(deps.messages ? createMessageTools({ messages: deps.messages, note: deps.note }) : []),
  ];
}
