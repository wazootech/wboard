import type { AgentRun } from "@/agent/contract.ts";
import { setNames, startsProgram } from "@/agent/run-env.ts";
import type { Billing } from "@/core/spend.ts";

/**
 * Who pays for a Claude Code run, from what the run reports and what the host gives it. `apiKeySource` on the
 * `system/init` event is documented at https://code.claude.com/docs/en/agent-sdk/typescript#apikeysource. None of its
 * values proves a subscription, so nothing here says so.
 */

// The documented sources that are a key. `none` is a claude.ai login, a bearer token, or a cloud provider.
const KEYS = ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"];
const PROVIDER = /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY|ANTHROPIC_AWS|MANTLE)$/;

type Event = { type?: unknown; subtype?: unknown; apiKeySource?: unknown } | null | undefined;

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * initEvent finds the `system/init` event Claude Code printed itself. Only a command that asks for JSON is read, so a
 * model's words are always inside a string there, and only a whole list, or JSON on every line, counts.
 */
function initEvent(command: string[], stdout: string): Event {
  const format = /--output-format[= ](stream-json|json)(?= |$)/;
  if (!format.test(command.join(" "))) return undefined;
  const whole = parse(stdout.trim());
  const events = (whole === undefined ? stdout.trim().split("\n").map(parse) : [whole].flat()) as Event[];
  if (events.includes(undefined)) return undefined;
  return events.find((event) => event?.type === "system" && event.subtype === "init");
}

/** claudeBilling says who pays for a run. Whatever it cannot tell apart is unknown. */
export function claudeBilling({ command, env, stdout = "" }: AgentRun): Billing {
  if (!startsProgram(command, "claude")) return "unknown";
  const set = setNames(env);
  const provider = set.some((name) => PROVIDER.test(name) && !/^(0|false|no|off)$/i.test(env[name] ?? "1"));
  const init = initEvent(command, stdout);
  if (!init) return provider || set.includes("ANTHROPIC_API_KEY") ? "api_key" : "unknown";
  if (KEYS.includes(init.apiKeySource as string)) return "api_key";
  return init.apiKeySource === "none" && provider ? "api_key" : "unknown";
}
