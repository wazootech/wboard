import { readOutput } from "@/agent/claude-result.ts";
import type { AgentAdapter } from "@/agent/contract.ts";

/** claudeCode is the adapter for Claude Code, run with `claude -p --output-format json`. */
export const claudeCode: AgentAdapter = {
  id: "claude-code",
  capabilities: { reportsUsage: true, reportsCost: true },
  readResult: readOutput,
};
