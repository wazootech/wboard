import { expect, test } from "bun:test";
import { agentFor, clientAgent, hookAgent, SESSION_ENV } from "@/agent/registry.ts";

test("each program's client name, hooks and session variables are its adapter's", () => {
  expect(clientAgent("Claude-Code")?.id).toBe("claude-code");
  expect(clientAgent("codex-mcp-client")?.id).toBe("codex");
  expect(clientAgent("other")).toBeUndefined();
  expect(hookAgent({ type: "agent-turn-complete" }).id).toBe("codex");
  expect(hookAgent({ hook_event_name: "Stop" }).id).toBe("claude-code");
  expect(SESSION_ENV).toEqual(["CLAUDE_CODE_BRIDGE_SESSION_ID"]);
});

test("the board names who acts after the harness's adapter", () => {
  expect(["claude-code", "codex", "other"].map((name) => agentFor(name).agent)).toEqual(["claude", "codex", "other"]);
});
