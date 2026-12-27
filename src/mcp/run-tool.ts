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

/** runTools returns wboard_runs. */
export function runTools(messages: () => MessageClient): Tool[] {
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
  ];
}
