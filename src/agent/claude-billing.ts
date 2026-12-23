import type { AgentRun } from "@/agent/contract.ts";
import type { Billing } from "@/core/spend.ts";

/**
 * Who pays for a Claude Code run, only as the run itself proves it: the `apiKeySource` of its `system/init` event,
 * documented at https://code.claude.com/docs/en/agent-sdk/typescript#apikeysource.
 */

// The documented sources that are a key. `none` is a claude.ai login, a bearer token, or a cloud provider.
const KEYS = ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"];

type Event = { type?: unknown; subtype?: unknown; apiKeySource?: unknown } | null | undefined;

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// A wrapper is another command: wboard cannot tell what it prints.
const isClaude = (program = "") => /(^|[\\/])claude(\.exe|\.cmd)?$/i.test(program);

/**
 * initEvent finds the `system/init` event Claude Code printed itself. Only a command that asks for JSON is read, so a
 * model's words are always inside a string there, and only a whole list, or JSON on every line, counts.
 */
function initEvent(command: string[], stdout: string): Event {
  const format = /--output-format[= ](stream-json|json)(?= |$)/;
  if (!isClaude(command[0]) || !format.test(command.join(" "))) return undefined;
  const whole = parse(stdout.trim());
  const events = (whole === undefined ? stdout.trim().split("\n").map(parse) : [whole].flat()) as Event[];
  if (events.includes(undefined)) return undefined;
  return events.find((event) => event?.type === "system" && event.subtype === "init");
}

/** claudeBilling says who pays for a run. Without proof it is unknown. */
export function claudeBilling({ command, stdout }: AgentRun): Billing {
  const source = initEvent(command, stdout)?.apiKeySource;
  return KEYS.includes(source as string) ? "api_key" : "unknown";
}
