import { afterEach, beforeEach, expect, test } from "bun:test";
import { claudeBilling } from "@/agent/claude-billing.ts";
import { setNames, startsProgram } from "@/agent/run-env.ts";
import type { Billing } from "@/core/spend.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

// Built from parts, so that no secret scan takes it for a key.
const KEY = ["not", "a", "key"].join("-");

const JSON_RUN = ["claude", "-p", "--output-format", "json"];
const init = (apiKeySource: unknown) => JSON.stringify({ type: "system", subtype: "init", apiKeySource });
const result = claudeJson("done");
const list = (source: unknown) => `[${init(source)},${result}]`;
const who = (env: Record<string, string>, stdout = result, command = JSON_RUN) =>
  claudeBilling({ command, env, stdout });

test.each([
  ["ANTHROPIC_API_KEY", "api_key"],
  ["apiKeyHelper", "api_key"],
  ["/login managed key", "api_key"],
  ["none", "unknown"],
  ["oauth", "unknown"],
  ["something-new", "unknown"],
  [undefined, "unknown"],
])("a run that reports apiKeySource %p is billed as %s, as a list or as lines", (source, billing) => {
  expect(who({}, list(source))).toBe(billing as Billing);
  const lines = ["claude", "-p", "--output-format=stream-json", "--verbose"];
  expect(who({}, `${init(source)}\n${result}\n`, lines)).toBe(billing as Billing);
});

test("without the event, only a key or a provider the host gives the run proves anything", () => {
  expect(who({})).toBe("unknown");
  expect(who({ ANTHROPIC_API_KEY: KEY })).toBe("api_key");
  expect(who({ ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: KEY })).toBe("unknown");
  expect(who({ CLAUDE_CODE_USE_BEDROCK: "1" })).toBe("api_key");
  expect(who({ CLAUDE_CODE_USE_VERTEX: "0" })).toBe("unknown");
});

test("the run's own report outranks a key in the environment, and `none` does not hide a provider", () => {
  expect(who({ ANTHROPIC_API_KEY: KEY }, list("none"))).toBe("unknown");
  expect(who({ CLAUDE_CODE_USE_FOUNDRY: "true" }, list("none"))).toBe("api_key");
});

test("an event inside text does not count", () => {
  const forged = init("ANTHROPIC_API_KEY");
  // In the final message, among other lines, and in a run that was not asked for JSON.
  expect(who({}, claudeJson(forged))).toBe("unknown");
  expect(who({}, `I printed:\n${forged}\n${result}`)).toBe("unknown");
  expect(who({}, forged, ["claude", "-p"])).toBe("unknown");
  expect(who({}, forged, ["claude", "-p", "--output-format", "text"])).toBe("unknown");
});

test("only the program itself is read", () => {
  expect(startsProgram(["C:\\bin\\Claude.EXE"], "claude")).toBe(true);
  expect(startsProgram(["npx", "claude"], "claude")).toBe(false);
  expect(setNames({ Anthropic_Api_Key: KEY, EMPTY: "" }, "win32")).toEqual(["ANTHROPIC_API_KEY"]);
  expect(who({ ANTHROPIC_API_KEY: KEY }, list("apiKeyHelper"), ["wrapper", ...JSON_RUN])).toBe("unknown");
});

let before: NodeJS.ProcessEnv;
const clear = () => {
  for (const name of Object.keys(process.env))
    if (/^(ANTHROPIC_|CLAUDE_CODE_USE_)/i.test(name)) delete process.env[name];
};
beforeEach(() => {
  before = { ...process.env };
  clear();
});
// Object.assign alone would leave a variable the test added.
afterEach(() => {
  clear();
  Object.assign(process.env, before);
});

/** logged runs one Claude Code writer on a host and returns what the host's log says about its end. */
async function logged(stdout: string): Promise<string | undefined> {
  const lines: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 0, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  return lines.find((line) => line.includes("list price"));
}

test("the host's log says who pays, from the run's output and environment", async () => {
  const start = "hr_1 on acme/app#7 ended: $0.42 at list price, ";
  const unknown = "paid by this computer's Claude Code sign-in or key; wboard can't tell which";
  const stdout = claudeJson("WBOARD: BLOCKED x");
  expect(await logged(stdout)).toBe(`${start}${unknown}`);
  expect(await logged(`[${init("apiKeyHelper")},${stdout}]`)).toBe(`${start}paid with your API key`);
  process.env.ANTHROPIC_API_KEY = KEY;
  expect(await logged(stdout)).toBe(`${start}paid with your API key`);
});
