import type { AgentResult, AgentUsage } from "@/agent/contract.ts";
import { reasonLine } from "@/agent/reason.ts";

/**
 * Codex's `exec --json` output (#399): one event per line, from `thread.started` to `turn.completed` or `turn.failed`.
 * No event names the model, a price or a duration, so none is read.
 */

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? (value as Fields) : {});

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const linesOf = (stdout: string): string[] => stdout.split("\n").filter((line) => line.trim() !== "");

const ends = (event: Fields) => event.type === "turn.completed" || event.type === "turn.failed";

// A warning is also an item, and Codex prints one before it has done anything.
const works = (event: Fields) =>
  typeof event.type === "string" && event.type.startsWith("item.") && fields(event.item).type !== "error";

/**
 * codexProgress says how far a run has come, from what it has printed so far: "started" once an item shows that Codex
 * works, "finished" once the last line is the event that ends the run. The host asks again as output arrives, so only
 * the last line, then the lines up to the first item, are read.
 */
export function codexProgress(stdout: string): "started" | "finished" | undefined {
  const text = stdout.trimEnd();
  if (ends(fields(parse(text.slice(text.lastIndexOf("\n") + 1))))) return "finished";
  for (let from = 0; from < text.length;) {
    const next = text.indexOf("\n", from);
    const to = next < 0 ? text.length : next;
    if (works(fields(parse(text.slice(from, to))))) return "started";
    from = to + 1;
  }
  return undefined;
}

/** whole is true for one run's events: it starts once, ends once, and nothing follows the end. */
function whole(events: Fields[]): boolean {
  const once = (found: (event: Fields) => boolean, at: number) =>
    events.findIndex(found) === at && events.findLastIndex(found) === at;
  return (
    events.every((event) => typeof event.type === "string") &&
    once((event) => event.type === "thread.started", 0) &&
    once(ends, events.length - 1)
  );
}

/** failure is one safe line of a failed turn's message, which is often the model API's own error as JSON. */
function failure(event: Fields): string | undefined {
  const said = fields(event.error).message;
  const message = typeof said === "string" ? said : "";
  const json = fields(parse(message));
  if (Object.keys(json).length === 0) return reasonLine("", message);
  // Only the API error's code and message are kept, never the rest of what it sent.
  const error = fields(json.error);
  const kind = [error.code, error.type].find((part) => typeof part === "string");
  return reasonLine(typeof kind === "string" ? kind : "", typeof error.message === "string" ? error.message : "");
}

/** usageOf is a finished turn's counts. Codex counts cache reads and writes in `input_tokens`. */
function usageOf(usage: Fields): AgentUsage {
  const count = (name: string) => {
    const value = usage[name];
    return Number.isFinite(value) && (value as number) > 0 ? Math.round(value as number) : 0;
  };
  const cacheReadTokens = count("cached_input_tokens");
  const cacheWriteTokens = count("cache_write_input_tokens");
  return {
    inputTokens: Math.max(0, count("input_tokens") - cacheReadTokens - cacheWriteTokens),
    outputTokens: count("output_tokens"),
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/**
 * readCodex reads everything a run printed. An `error` event Codex retries and an `error` item are only warnings. Output
 * that is not one whole run is spoiled; no output at all is a run that never began.
 */
export function readCodex(stdout: string): AgentResult {
  const events = linesOf(stdout).map((line) => fields(parse(line)));
  if (events.length === 0) return { text: "" };
  if (!whole(events)) return { text: "", spoiled: true };
  const id = events[0]!.thread_id;
  const session = typeof id === "string" && id !== "" ? { sessionId: id } : {};
  const last = events.at(-1)!;
  if (last.type === "turn.failed") {
    const reason = failure(last);
    return { text: "", failed: true, ...(reason && { reason }), ...session };
  }
  const said = events.findLast((e) => e.type === "item.completed" && fields(e.item).type === "agent_message");
  const text = fields(said?.item).text;
  return { text: typeof text === "string" ? text : "", usage: usageOf(fields(last.usage)), ...session };
}
