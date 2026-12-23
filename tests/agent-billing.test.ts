import { expect, test } from "bun:test";
import { claudeBilling } from "@/agent/claude-billing.ts";
import type { Billing } from "@/core/spend.ts";
import { claudeJson, hostWorld, RUNS } from "./fixtures/host-world.ts";

const JSON_RUN = ["claude", "-p", "--output-format", "json"];
const event = (fields: object) => JSON.stringify({ type: "system", subtype: "init", ...fields });
const init = (apiKeySource: unknown) => event({ apiKeySource });
const KEY_INIT = init("ANTHROPIC_API_KEY");
const result = claudeJson("done");
const list = (first: string) => `[${first},${result}]`;
const who = (stdout: string, command = JSON_RUN) => claudeBilling({ command, stdout });

test.each([
  ["ANTHROPIC_API_KEY", "api_key"],
  ["apiKeyHelper", "api_key"],
  ["/login managed key", "api_key"],
  ["none", "unknown"],
  ["oauth", "unknown"],
  ["something-new", "unknown"],
  [undefined, "unknown"],
])("a run that reports apiKeySource %p is billed as %s, as a list or as lines", (source, billing) => {
  expect(who(list(init(source)))).toBe(billing as Billing);
  const lines = ["claude", "-p", "--output-format=stream-json", "--verbose"];
  expect(who(`${init(source)}\n${result}\n`, lines)).toBe(billing as Billing);
});

test("only the `system/init` event counts", () => {
  for (const other of [{ type: "assistant" }, { subtype: "hook_started" }])
    expect(who(list(event({ ...other, apiKeySource: "apiKeyHelper" })))).toBe("unknown");
  expect(who(result)).toBe("unknown");
});

test("only Claude Code's own JSON is read, so an event inside text does not count", () => {
  expect(who(claudeJson(KEY_INIT))).toBe("unknown");
  expect(who(`I printed:\n${KEY_INIT}\n${result}`)).toBe("unknown");
  for (const format of [[], ["--output-format", "text"], ["--output-format", "jsonl"]])
    expect(who(list(KEY_INIT), ["claude", "-p", ...format])).toBe("unknown");
  for (const program of [["wrapper"], ["npx", "claude"]])
    expect(who(list(KEY_INIT), [...program, ...JSON_RUN.slice(1)])).toBe("unknown");
  expect(who(list(KEY_INIT), ["C:\\bin\\Claude.EXE", ...JSON_RUN.slice(1)])).toBe("api_key");
});

/** logged runs one Claude Code writer on a host and returns what the host's log says about who pays. */
async function logged(stdout: string): Promise<string[]> {
  const lines: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    RUNS,
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 0, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  return lines.filter((line) => line.includes("ended:"));
}

test("the host's log says who pays, with a price and without one", async () => {
  const start = "hr_1 on acme/app#7 ended: ";
  const priced = claudeJson("WBOARD: BLOCKED x");
  const unpriced = JSON.stringify({ type: "result", result: "WBOARD: BLOCKED x" });
  expect(await logged(priced)).toEqual([`${start}$0.42 at list price, wboard can't tell who pays`]);
  expect(await logged(`[${KEY_INIT},${priced}]`)).toEqual([`${start}$0.42 at list price, paid with your API key`]);
  expect(await logged(`[${KEY_INIT},${unpriced}]`)).toEqual([`${start}paid with your API key`]);
  expect(await logged(unpriced)).toEqual([]);
});
