import { type AgentSamples, EARLIER_REPORT } from "./agent-conformance.ts";

/** Claude Code's samples, in the shape of its `--output-format json`. Every ID and number is made up. */

const usage = {
  input_tokens: 12,
  cache_creation_input_tokens: 2048,
  cache_read_input_tokens: 40_960,
  output_tokens: 310,
  service_tier: "standard",
};
const modelUsage = {
  "claude-haiku-5-5": { inputTokens: 400, outputTokens: 12, costUSD: 0.001 },
  "claude-opus-5-6": { inputTokens: 12, outputTokens: 298, costUSD: 0.19 },
};
const SESSION = "00000000-0000-4000-8000-000000000001";
const DONE = "Fixed it.\nWBOARD: DONE https://github.com/acme/app/pull/9";

const result = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 61_400,
    num_turns: 7,
    result: DONE,
    session_id: SESSION,
    total_cost_usd: 0.1912,
    usage,
    modelUsage,
    permission_denials: [],
    ...over,
  });

const counts = {
  inputTokens: 12,
  outputTokens: 310,
  cacheReadTokens: 40_960,
  cacheWriteTokens: 2048,
  activeSeconds: 61,
};
const reads = { text: DONE, usage: counts, model: "claude-opus-5-6", sessionId: SESSION };
const init = JSON.stringify({ type: "system", subtype: "init", session_id: SESSION, tools: [] });
const earlier = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: EARLIER_REPORT }] } });
const error = (said: string) => ({
  subtype: "error_during_execution",
  is_error: true,
  result: undefined,
  errors: [said],
});

/** CLAUDE_SAMPLES is Claude Code's side of the conformance tests. */
export const CLAUDE_SAMPLES: AgentSamples = {
  command: ["claude", "-p", "--output-format", "json", "--model", "{model}", "--add-dir", "{cwd}", "-n", "{task}"],
  good: { stdout: result(), reads: { ...reads, listCents: 19 } },
  unpriced: { stdout: result({ total_cost_usd: undefined }), reads },
  warned: {
    stdout: result({ permission_denials: [{ tool_name: "Bash" }] }),
    reads: { ...reads, listCents: 19 },
  },
  failed: [
    (said) => result({ is_error: true, result: said }),
    (said) => result(error(said)),
    (said) => `[${init},${earlier},${result({ is_error: true, result: said })}]`,
    (said) => `[${init},${earlier},${result(error(said))}]`,
  ],
  cutOff: result().slice(0, -40),
  spoiled: [`${result()}\nstill serving`, `starting\n${result()}`, `${result()}\n${result()}`],
  clients: ["claude-code", "Claude-Code"],
  paid: [
    { env: {}, signIn: "claude.ai", billing: "subscription" },
    // Built from parts, so that no secret scan takes it for a key.
    { env: { ANTHROPIC_API_KEY: ["not", "a", "key"].join("-") }, signIn: "api_key", billing: "api_key" },
  ],
  linked: { CLAUDE_CODE_BRIDGE_SESSION_ID: "session_01TestAaaaaaaaaaaaaaaaaaa" },
};
