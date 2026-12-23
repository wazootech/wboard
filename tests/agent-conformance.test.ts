import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { HookPayload } from "@/agent/contract.ts";
import { reasonLine } from "@/agent/reason.ts";
import { agentFor } from "@/agent/registry.ts";
import { CLAUDE_SAMPLES } from "./fixtures/agent-claude.ts";
import { CODEX_REFUSAL, CODEX_SAMPLES } from "./fixtures/agent-codex.ts";
import { AGENT_CHECKS, agentProblems, type AgentSubject } from "./fixtures/agent-conformance.ts";

const hook = (program: string, name: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "fixtures", program, `${name}.json`), "utf8")) as HookPayload;

const CODEX_HOOKS = {
  own: ["session-start", "user-prompt-submit", "post-tool-use", "stop", "session-end", "notify"].map((name) =>
    hook("codex", name),
  ),
  other: ["session-start", "post-tool-use"].map((name) => hook("claude", name)),
};

/** plain is any other command's samples: its whole output is its final message. */
const plain = {
  command: ["other", "--model", "{model}", "{cwd}", "{task}"],
  good: { stdout: "done\nWBOARD: BLOCKED x", reads: { text: "done\nWBOARD: BLOCKED x" } },
};

const SUBJECTS: AgentSubject[] = [
  { adapter: agentFor("claude-code"), ...CLAUDE_SAMPLES },
  { adapter: agentFor("other"), ...plain },
  // Until #399, Codex has presence of its own and its runs are any other command's.
  {
    adapter: agentFor("codex"),
    ...plain,
    command: ["codex", ...plain.command.slice(1)],
    paid: CODEX_SAMPLES.paid,
    clients: CODEX_SAMPLES.clients,
    hooks: CODEX_HOOKS,
  },
];

for (const subject of SUBJECTS) {
  describe(`the agent contract on ${subject.adapter.id} (#396)`, () => {
    for (const [name, check] of Object.entries(AGENT_CHECKS)) test(name, () => check(subject));
  });
}

test("Codex's real output is not read yet, so #399's adapter cannot claim usage with today's reading", () => {
  const codex = agentFor("codex");
  const claimed = { ...codex, capabilities: { reportsUsage: true, reportsCost: false, runsRoles: true } };
  expect(agentProblems({ adapter: claimed, ...CODEX_SAMPLES, hooks: CODEX_HOOKS })).toEqual([
    "a good run reads as its final message and what it reported",
    "a warning on the way is not a failure",
    "a failed run says so, in the program's words",
    "output without its last event is spoiled",
    "mixed or forged output is spoiled",
  ]);
});

test("a known gap: an error without a final message loses the usage and price Claude Code reported", () => {
  const stdout = JSON.stringify({
    type: "result",
    subtype: "error_max_turns",
    is_error: true,
    total_cost_usd: 0.4,
    usage: { input_tokens: 12, output_tokens: 3 },
  });
  const { failed, usage, listCents } = agentFor("claude-code").readResult(stdout);
  expect({ failed, usage, listCents }).toEqual({ failed: true, usage: undefined, listCents: undefined });
});

test("the line kept of Codex's refusal still names the model and the error", () => {
  const reason = reasonLine("", CODEX_REFUSAL);
  expect(reason).toContain("The 'gpt-5.5' model is not supported");
  expect(reason).toContain("model_not_found");
});
