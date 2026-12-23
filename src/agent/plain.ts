import { readOutput } from "@/agent/claude-result.ts";
import type { AgentAdapter } from "@/agent/contract.ts";
import { templateStart } from "@/agent/start.ts";

/**
 * plainAgent is any other command: it prints its final message and exits, and promises no counts. `host.runs` also
 * lets such a command print Claude Code's JSON, as a wrapper under another name does, so that format is still read.
 */
export function plainAgent(id: string): AgentAdapter {
  return {
    id,
    agent: id,
    // The host does no git steps, so any command has to deliver its own work.
    capabilities: { reportsUsage: false, reportsCost: false, runsRoles: false, deliversItself: true },
    presence: {},
    startRun: templateStart,
    readResult: readOutput,
    paidBy: () => "unknown",
  };
}
