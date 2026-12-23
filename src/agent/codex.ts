import type { AgentAdapter, HookPayload } from "@/agent/contract.ts";
import { plainAgent } from "@/agent/plain.ts";
import { setNames, startsProgram } from "@/agent/run-env.ts";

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
 * billing knows one thing until #399: `CODEX_API_KEY` overrides the ChatGPT sign-in. Without it, `codex login status`
 * would have to say.
 */
const billing: AgentAdapter["billing"] = ({ command, env }) =>
  startsProgram(command, "codex") && setNames(env).includes("CODEX_API_KEY") ? "api_key" : "unknown";

/** codex is Codex's presence. Its runs are still any other command's; #399 gives them their own reading. */
export const codex: AgentAdapter = {
  ...plainAgent("codex"),
  billing,
  presence: { ownsClient: (name) => name.includes("codex"), sentHook },
};
