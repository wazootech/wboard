import { aliasNote } from "@/core/alias.ts";
import { DELIVERY_LATENCY } from "@/core/delivery.ts";
import { underLine } from "@/core/delegation/view.ts";
import type { Tool } from "@/mcp/protocol.ts";
import type { LiveRun, MessageClient } from "@/presence/messages.ts";

const runLine = (run: LiveRun) => {
  const who = [run.harness, run.agent, run.adapter].filter(Boolean).join("/");
  const kind = run.kind ? ` ${run.kind}` : "";
  const reach = run.delivery ? ` [${run.delivery}: ${DELIVERY_LATENCY[run.delivery]}]` : "";
  const { delegation: d } = run;
  const under = d ? ` ${underLine(d.id, d.status, d.spentCents, d.ceilingCents)}` : run.legacy ? " pre-delegation" : "";
  const evidence = run.evidence ? ` evidence ${run.evidence}` : "";
  return `run:${run.id} ${run.login} ${who}${kind}${run.task ? ` on ${run.task}` : ""}${reach}${under}${evidence}`;
};

// The local MCP server writes to stderr; the hosted Worker passes console.warn as `note` instead.
const defaultNote = (line: string) => void process.stderr.write(`${line}\n`);

/** runTools returns wboard_runs, and wboard_sessions, its deprecated alias, which also writes a note per call. */
export function runTools(messages: () => MessageClient, note: (line: string) => void = defaultNote): Tool[] {
  const list = async () => (await messages().runs()).map(runLine).join("\n") || "no live runs";
  return [
    {
      name: "wboard_runs",
      description:
        "List the live runs in the org: who runs them, the work item each holds, and how soon a message reaches each " +
        "(push, hook, or poll).",
      inputSchema: { type: "object", properties: {} },
      run: list,
    },
    {
      // TODO(#329): remove after one release
      name: "wboard_sessions",
      description: "Deprecated alias of wboard_runs. It returns the same list.",
      inputSchema: { type: "object", properties: {} },
      run() {
        const line = aliasNote("wboard_sessions");
        if (line) note(line);
        return list();
      },
    },
  ];
}
