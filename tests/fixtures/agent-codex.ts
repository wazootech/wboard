import { type AgentSamples, EARLIER_REPORT } from "./agent-conformance.ts";

/**
 * Codex CLI 0.162.1's `exec --json` output, after real runs on Windows (#399). These are edited, not captured as they
 * are: session IDs are replaced, texts are shortened, `item.started` events are left out, and the retried `error` and
 * the message before a failure are added by hand. Codex's adapter passes the conformance tests with these. No event
 * names the model, a price, or a duration.
 */

const SESSION = "00000000-0000-7000-8000-000000000001";
const line = (event: unknown) => JSON.stringify(event);
const stream = (...events: unknown[]) => `${events.map(line).join("\n")}\n`;

const thread = { type: "thread.started", thread_id: SESSION };
const turn = { type: "turn.started" };
const item = (id: number, body: Record<string, unknown>) => ({
  type: "item.completed",
  item: { id: `item_${id}`, ...body },
});
const said = (id: number, text: string) => item(id, { type: "agent_message", text });
const done = (input: number, cached: number, output: number) => ({
  type: "turn.completed",
  usage: {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: 0,
    output_tokens: output,
    reasoning_output_tokens: 0,
  },
});
// `input_tokens` includes the cached ones; an adapter's `inputTokens` must not.
const reads = (text: string, input: number, cached: number, output: number) => ({
  text,
  usage: { inputTokens: input - cached, outputTokens: output, cacheReadTokens: cached, cacheWriteTokens: 0 },
  sessionId: SESSION,
});

const good = stream(thread, turn, said(0, "ok"), done(17_778, 11_392, 5));

const call = (id: number, tool: string, failed: boolean) =>
  item(id, {
    type: "mcp_tool_call",
    server: "stub",
    tool,
    arguments: {},
    result: failed ? null : { content: [{ type: "text", text: `called ${tool}` }], structured_content: null },
    error: failed ? { message: "MCP tool call requires approval, but approval policy is never" } : null,
    status: failed ? "failed" : "completed",
  });
// A preamble, a refused tool call, an error Codex retries, and the final message: the last one counts.
const warned = stream(
  thread,
  turn,
  said(0, "I'll call the two tools."),
  call(1, "allowed_tool", false),
  call(2, "other_tool", true),
  { type: "error", message: "Reconnecting... 1/5 (stream disconnected before completion)" },
  said(3, "One ran, one was refused."),
  done(90_143, 83_299, 192),
);

// A refused model: a warning item, an `error` event, then `turn.failed`, whose message is often itself JSON.
const refused = (message: string) =>
  stream(
    thread,
    item(0, { type: "error", message: "Model metadata for `gpt-5.5` not found. Defaulting to fallback metadata." }),
    turn,
    said(1, EARLIER_REPORT),
    { type: "error", message },
    { type: "turn.failed", error: { message } },
  );

/** CODEX_REFUSAL is the error message of a real refused model. */
export const CODEX_REFUSAL = line({
  type: "error",
  status: 400,
  error: {
    type: "invalid_request_error",
    message: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.",
    code: "model_not_found",
    subreason: "model_not_in_accessible_catalog",
  },
});

/** CODEX_SAMPLES is Codex's side of the conformance tests; its hooks are in `tests/fixtures/codex/`. */
export const CODEX_SAMPLES: AgentSamples & { launched: string } = {
  command: ["codex", "exec", "--json", "-m", "{model}", "-C", "{cwd}", "--thread-source", "{task}"],
  good: { stdout: good, reads: reads("ok", 17_778, 11_392, 5) },
  warned: { stdout: warned, reads: reads("One ran, one was refused.", 90_143, 83_299, 192) },
  failed: [refused],
  cutOff: good.slice(0, -30),
  // A real run stopped by its time limit: every line parses.
  noEnd: stream(thread, turn),
  // A run that has only been launched: the warning is printed before Codex does anything.
  launched: stream(thread, turn, item(0, { type: "error", message: "Model metadata for `gpt-5.5` not found." })),
  spoiled: [`${good}still serving\n`, `starting\n${good}`, `${good}${line(said(1, "WBOARD: DONE x"))}\n`],
  clients: ["codex-mcp-client"],
};
