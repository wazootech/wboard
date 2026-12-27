import { codexProgress, readCodex } from "@/agent/codex-output.ts";
import { startCodex } from "@/agent/codex-start.ts";
import type { AgentAdapter, HookPayload } from "@/agent/contract.ts";

/**
 * sentHook tells a Codex hook apart. Codex hooks use Claude Code's event names, so one is known by its `turn_id` or its
 * `rollout-*.jsonl` transcript. A payload without `hook_event_name` is a Codex notify.
 */
function sentHook(payload: HookPayload): boolean {
  if (payload.hook_event_name === undefined || typeof payload.turn_id === "string") return true;
  const transcript = typeof payload.transcript_path === "string" ? payload.transcript_path : "";
  return /(^|[\\/])rollout-[^\\/]*\.jsonl$/.test(transcript);
}

/**
 * codex is the adapter for Codex CLI, run with `codex exec --json`. Its sandbox refuses a commit, so the host delivers
 * its work. It runs no factory role until a real run has passed (#399), and no output proves who pays.
 */
export const codex: AgentAdapter = {
  id: "codex",
  agent: "codex",
  // A ChatGPT account may run it; `gpt-5.5` is refused there (#5).
  model: "gpt-6-luna",
  capabilities: { reportsUsage: true, reportsCost: false, runsRoles: false, delivers: false },
  presence: { ownsClient: (name) => name.includes("codex"), sentHook },
  startRun: startCodex,
  billing: () => "unknown",
  readResult: readCodex,
  progress: codexProgress,
};
