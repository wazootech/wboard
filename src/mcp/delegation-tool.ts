import { Said } from "@/core/scm/transient.ts";
import { viewText } from "@/core/delegation/view.ts";
import type { Tool } from "@/mcp/protocol.ts";
import type { MessageClient } from "@/presence/messages.ts";

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

/** delegationTool is the read-only `wboard_delegation` tool: a person changes a delegation on the board, never a message. */
export function delegationTool(messages: () => MessageClient): Tool {
  return {
    name: "wboard_delegation",
    description:
      "Read a delegation: its terms, status, spend, and chain for a work item. Read-only: a person narrows, retracts, or " +
      "supersedes a delegation on the board, never a message. A session reads only its own.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "owner/repo#123: the chain for this work item" },
        id: { type: "string", description: "dlg_…: one delegation" },
      },
    },
    async run(args) {
      const id = text(args.id);
      const task = text(args.task);
      if (!id && !task) throw new Said("name a work item or a delegation ID");
      const views = await messages().delegations(id ? { id } : { task });
      return views.map(viewText).join("\n\n") || "no delegations";
    },
  };
}
