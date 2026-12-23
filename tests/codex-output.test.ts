import { expect, test } from "bun:test";
import { codexProgress, readCodex } from "@/agent/codex-output.ts";
import { agentFor } from "@/agent/registry.ts";
import { CODEX_SAMPLES } from "./fixtures/agent-codex.ts";

const line = (event: unknown) => `${JSON.stringify(event)}\n`;
const thread = line({ type: "thread.started", thread_id: "s-1" });
const turn = line({ type: "turn.started" });
const warning = line({ type: "item.completed", item: { id: "item_0", type: "error", message: "no metadata" } });
const call = line({ type: "item.started", item: { id: "item_1", type: "command_execution" } });
const done = line({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 60 } });
const failed = (message: string) => line({ type: "turn.failed", error: { message } });

// Without it the host would never end a Codex run that stalls or outlives its end.
test("the Codex adapter tells the host how far a run has come", () => {
  expect(agentFor("codex").progress).toBe(codexProgress);
});

test("a run has started only once an item shows Codex at work", () => {
  // A recorded run stalled after these, and Codex warns before it does anything.
  expect([thread, `${thread}${turn}`, `${thread}${warning}${turn}`, ""].map(codexProgress)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(codexProgress(CODEX_SAMPLES.launched!)).toBeUndefined();
  expect(codexProgress(`${thread}${turn}${call}`)).toBe("started");
  expect(codexProgress(`${thread}${turn}${call}{"type":"turn.compl`)).toBe("started");
});

test("a run has finished when its last line ends the turn", () => {
  expect(codexProgress(`${thread}${turn}${done}`)).toBe("finished");
  expect(codexProgress(`${thread}${turn}${failed("no")}`)).toBe("finished");
  // The same words inside a message, or before more output, end nothing.
  const quoted = line({ type: "item.completed", item: { type: "agent_message", text: done } });
  expect(codexProgress(`${thread}${turn}${quoted}`)).toBe("started");
  expect(codexProgress(`${thread}${turn}${done}${call}`)).toBe("started");
});

test("a field of an unexpected type is no reason to throw", () => {
  const odd = { toString: 1 };
  expect(codexProgress(line({ type: odd }))).toBeUndefined();
  expect(readCodex(`${thread}${line({ type: "turn.failed", error: { message: odd } })}`).failed).toBe(true);
});

test("cache reads and writes are taken out of the input count", () => {
  const usage = { input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 10, output_tokens: 7 };
  expect(readCodex(`${thread}${line({ type: "turn.completed", usage })}`).usage).toEqual({
    inputTokens: 30,
    outputTokens: 7,
    cacheReadTokens: 60,
    cacheWriteTokens: 10,
  });
});

test("an API error sent as JSON gives its code and message and nothing else", () => {
  const sent = JSON.stringify({ status: 400, error: { code: "model_not_found", message: "no such model" }, id: "req" });
  expect(readCodex(`${thread}${failed(sent)}`).reason).toBe("model_not_found: no such model");
  expect(readCodex(`${thread}${failed('{"raw":"body"}')}`)).toEqual({ text: "", failed: true, sessionId: "s-1" });
});

test("two runs in one output are spoiled, and no output is not", () => {
  const run = `${thread}${turn}${done}`;
  expect(readCodex(`${run}${run}`)).toEqual({ text: "", spoiled: true });
  expect(readCodex(`${thread}${done}${done}`)).toEqual({ text: "", spoiled: true });
  expect(readCodex("")).toEqual({ text: "" });
});

test("a run's events begin with thread.started and end with the turn's end", () => {
  for (const stdout of [`${turn}${thread}${done}`, `${turn}${done}`, `${thread}${done}${turn}`, `${thread}${turn}`])
    expect(readCodex(stdout)).toEqual({ text: "", spoiled: true });
});

test("an event without a type, or a second start, spoils the output", () => {
  for (const stdout of [`${thread}${line({ item: {} })}${done}`, `${thread}${thread}${done}`])
    expect(readCodex(stdout)).toEqual({ text: "", spoiled: true });
});

test("only a completed agent_message is the final message", () => {
  const item = (type: string, kind: string, text: string) => line({ type, item: { type: kind, text } });
  const said = item("item.completed", "agent_message", "final");
  const later = [
    item("item.completed", "reasoning", "thought"),
    item("item.completed", "error", "warned"),
    item("item.updated", "agent_message", "partial"),
  ].join("");
  expect(readCodex(`${thread}${said}${later}${done}`).text).toBe("final");
});
