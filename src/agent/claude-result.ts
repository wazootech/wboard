import type { AgentResult, AgentUsage } from "@/agent/contract.ts";
import { reasonLine } from "@/agent/reason.ts";

/** Claude Code's `--output-format json`: one result object, or a list ending in one. */

type Fields = Record<string, unknown>;
const count = (value: unknown): number =>
  Number.isFinite(value) && (value as number) > 0 ? Math.round(value as number) : 0;

const parse = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
};

/** resultObject finds the result object in Claude Code's JSON output. */
function resultObject(stdout: string): Fields | undefined {
  const value = parse(stdout.trim())?.value;
  const last: unknown = Array.isArray(value) ? value.findLast((item) => (item as Fields)?.type === "result") : value;
  const result = (last ?? {}) as Fields;
  return result.type === "result" ? result : undefined;
}

/** mainModel is the model that wrote the most, of those `modelUsage` names: subagents and helpers add their own. */
function mainModel(modelUsage: unknown): string | undefined {
  const wrote = (entry: unknown) => count((entry as Fields | null)?.outputTokens);
  return Object.entries((modelUsage ?? {}) as Fields).sort((a, b) => wrote(b[1]) - wrote(a[1]))[0]?.[0];
}

/** named is what the result says about the run itself: its model and session, each only when given. */
function named(result: Fields | undefined): Pick<AgentResult, "model" | "sessionId"> {
  const model = mainModel(result?.modelUsage);
  const id = result?.session_id;
  return { ...(model && { model }), ...(typeof id === "string" && id !== "" && { sessionId: id }) };
}

/**
 * failureReason is one line saying why Claude Code's JSON output reports an error: its error subtype and the first line
 * of its error text. Output that reports no error gives nothing, so a model's final message is never logged.
 */
export function failureReason(stdout: string): string | undefined {
  const result = resultObject(stdout);
  if (!result) return undefined;
  const subtype = typeof result.subtype === "string" && result.subtype.startsWith("error") ? result.subtype : "";
  if (!subtype && result.is_error !== true) return undefined;
  const errors: unknown = Array.isArray(result.errors) ? result.errors[0] : undefined;
  const said = [result.is_error === true ? result.result : undefined, errors].find((t) => typeof t === "string" && t);
  return reasonLine(subtype, String(said ?? ""));
}

// How a line of structured output starts.
const JSON_START = /^(?:\{\s*"|\[\s*\{)/;

type Event = { type?: unknown; subtype?: unknown } | null | undefined;
const isInit = (event: Event) => event?.type === "system" && event.subtype === "init";
const isResult = (event: Event) => event?.type === "result";

/**
 * isSpoiled is true for output that starts like JSON, or holds a line starting like Claude Code's result, and does not
 * parse. One JSON value on every line is whole too, unless lines follow a result. Claude Code's events, as a whole list
 * or JSON on every line, are also spoiled without a result: the run's end is missing.
 */
export function isSpoiled(stdout: string): boolean {
  const text = stdout.trim();
  const whole = parse(text);
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const values = lines.map((line) => parse(line)?.value as Event);
  const events = whole ? ([whole.value].flat() as Event[]) : values.includes(undefined) ? [] : values;
  if (events.some(isInit) && !events.some(isResult)) return true;
  if (whole || !(JSON_START.test(text) || text.includes('\n{"type":"result"'))) return false;
  // A report may open by quoting the `system/init` line, when no other line looks like an event.
  if (isInit(values[0]) && !lines.slice(1).some((line) => JSON_START.test(line.trim()))) return false;
  const result = values.findIndex(isResult);
  return values.includes(undefined) || (result >= 0 && result < values.length - 1);
}

/**
 * readOutput reads a headless run's stdout. Claude Code's `--output-format json` gives the final message as
 * `result`, token counts as `usage`, a list price as `total_cost_usd`, and the models as `modelUsage`; any other
 * output is the final message.
 */
export function readOutput(stdout: string): AgentResult {
  // Spoiled output is read for nothing: part of a report or verdict must not pass for the whole.
  if (isSpoiled(stdout)) return { text: "", spoiled: true };
  const reason = failureReason(stdout);
  const result = resultObject(stdout);
  const about = { ...(reason && { reason }), ...named(result) };
  // An error such as `error_max_turns` has no final message and is still a failed run.
  const failed = (result?.is_error === true || reason !== undefined) && { failed: true };
  if (typeof result?.result !== "string") return { text: stdout, ...about, ...failed };
  const u = (result.usage ?? {}) as Fields;
  const seconds = Number(result.duration_ms) / 1000;
  const usage: AgentUsage = {
    inputTokens: count(u.input_tokens),
    outputTokens: count(u.output_tokens),
    cacheReadTokens: count(u.cache_read_input_tokens),
    cacheWriteTokens: count(u.cache_creation_input_tokens),
    ...(Number.isFinite(seconds) && { activeSeconds: count(seconds) }),
  };
  const cost = Number(result.total_cost_usd);
  const listCents = Number.isFinite(cost) && cost >= 0 ? Math.round(cost * 100) : undefined;
  return {
    text: result.result,
    usage,
    ...about,
    ...(result.is_error === true && { failed: true }),
    ...(listCents !== undefined && { listCents }),
  };
}
