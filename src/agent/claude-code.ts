import { askClaudeSignIn, claudeBilling, readClaudeSignIn } from "@/agent/claude-billing.ts";
import { readOutput } from "@/agent/claude-result.ts";
import type { AgentAdapter } from "@/agent/contract.ts";
import { templateStart } from "@/agent/start.ts";
import { isSessionUrl } from "@/core/sessions.ts";

/**
 * claudeSessionUrl is the live claude.ai link of a Claude Code session, when Claude Code runs it there (web or Remote
 * Control) and sets CLAUDE_CODE_BRIDGE_SESSION_ID to its `session_…` id. Otherwise none: a local `session_id` is not
 * a link.
 */
export function claudeSessionUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const url = `https://claude.ai/code/${env.CLAUDE_CODE_BRIDGE_SESSION_ID ?? ""}`;
  return isSessionUrl(url) ? url : undefined;
}

/** claudeCode is the adapter for Claude Code, run with `claude -p --output-format json`. */
export const claudeCode: AgentAdapter = {
  id: "claude-code",
  agent: "claude",
  capabilities: { reportsUsage: true, reportsCost: true, runsRoles: true },
  presence: {
    ownsClient: (name) => name.includes("claude"),
    takesHookOutput: true,
    sessionUrl: claudeSessionUrl,
    sessionEnv: ["CLAUDE_CODE_BRIDGE_SESSION_ID"],
  },
  startRun: templateStart,
  askSignIn: askClaudeSignIn,
  readSignIn: readClaudeSignIn,
  billing: claudeBilling,
  readResult: readOutput,
};
