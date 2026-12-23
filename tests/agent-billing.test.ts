import { afterEach, beforeEach, expect, test } from "bun:test";
import { claudeBilling, readClaudeSignIn } from "@/agent/claude-billing.ts";
import { setNames, startsProgram } from "@/agent/run-env.ts";
import { outputSync } from "@/core/proc/spawn.ts";
import { signIns } from "@/host/sign-in.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

// Built from parts, so that no secret scan takes it for a key.
const KEY = ["not", "a", "key"].join("-");

const who = (env: Record<string, string>, signIn?: string, ...flags: string[]) =>
  claudeBilling({ command: ["claude", "-p", ...flags], env, signIn });

test("a subscription takes `claude auth status` saying so", () => {
  expect(who({}, "claude.ai")).toBe("subscription");
  expect(who({ CLAUDE_CODE_OAUTH_TOKEN: KEY }, "oauth_token")).toBe("subscription");
  for (const signIn of [undefined, "none", "third_party", "oauth_token"]) expect(who({}, signIn)).toBe("unknown");
  expect(who({ CLAUDE_CODE_OAUTH_TOKEN: KEY })).toBe("unknown");
});

test("an API key or a key helper is what pays, and an empty key is unset", () => {
  expect(who({ ANTHROPIC_API_KEY: KEY }, "claude.ai")).toBe("api_key");
  expect([who({}, "api_key"), who({}, "api_key_helper")]).toEqual(["api_key", "api_key"]);
  expect(who({ ANTHROPIC_API_KEY: "" }, "claude.ai")).toBe("subscription");
});

test("what outranks the sign-in and does not say who is billed is unknown", () => {
  const names = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];
  for (const name of [...names, "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_PROFILE"])
    expect(who({ [name]: "1", ANTHROPIC_API_KEY: KEY }, "claude.ai")).toBe("unknown");
  for (const flags of [["--settings", "x.json"], ["--setting-sources=user"], ["--bare"]])
    expect(who({}, "claude.ai", ...flags)).toBe("unknown");
  expect(who({ ANTHROPIC_API_KEY: KEY }, undefined, "--bare")).toBe("api_key");
});

test("only the program itself is asked, and only its method is kept", () => {
  expect(startsProgram(["C:\\bin\\Claude.EXE"], "claude")).toBe(true);
  expect(startsProgram(["npx", "claude"], "claude")).toBe(false);
  expect(setNames({ Anthropic_Api_Key: KEY, EMPTY: "" }, "win32")).toEqual(["ANTHROPIC_API_KEY"]);
  const status = JSON.stringify({ authMethod: "claude.ai", email: "ada@example.com" });
  expect(readClaudeSignIn(status)).toBe("claude.ai");
  expect(readClaudeSignIn(JSON.stringify({ authMethod: "ada@example.com" }))).toBeUndefined();
  const asked: string[][] = [];
  const output = (argv: string[]) => (asked.push(argv), status);
  const runs = { "claude-code": ["claude", "-p"], codex: ["codex", "exec"], other: ["claude", "-p"] };
  expect(signIns(runs, output)).toEqual({ "claude-code": "claude.ai" });
  expect(asked).toEqual([["claude", "auth", "status"]]);
  expect(signIns({ "claude-code": ["wrapper", "claude"] }, output)).toEqual({});
  expect(asked).toHaveLength(1);
});

test("outputSync gives what a program printed, whatever it exits with, and nothing for a missing one", () => {
  expect(outputSync([process.execPath, "-e", "process.stdout.write('hi'); process.exit(1)"])).toBe("hi");
  expect(outputSync(["wboard-no-such-program"])).toBeUndefined();
});

let before: NodeJS.ProcessEnv;
beforeEach(() => {
  before = { ...process.env };
  for (const name of Object.keys(process.env))
    if (/^(ANTHROPIC_|CLAUDE_CODE_USE_)/i.test(name)) delete process.env[name];
});
afterEach(() => void Object.assign(process.env, before));

/** logged runs one Claude Code writer on a host and returns what the host's log says about its end. */
async function logged(signIn?: string): Promise<string | undefined> {
  const lines: string[] = [];
  const stdout = claudeJson("WBOARD: BLOCKED x");
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      ...(signIn && { signIns: { "claude-code": signIn } }),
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

test("the host's log says who pays, from the environment the run got", async () => {
  const start = "hr_1 on acme/app#7 ended: $0.42 at list price, ";
  expect(await logged("claude.ai")).toBe(`${start}paid by your subscription`);
  expect(await logged()).toBe(`${start}can't tell who pays`);
  process.env.ANTHROPIC_API_KEY = KEY;
  expect(await logged("claude.ai")).toBe(`${start}paid with your API key`);
});
