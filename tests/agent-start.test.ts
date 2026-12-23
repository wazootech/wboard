import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { claudeCode } from "@/agent/claude-code.ts";
import { SPOILED } from "@/agent/reason.ts";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentFor } from "@/agent/registry.ts";
import { emptyFolders } from "@/host/scratch.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

afterEach(() => setSystemTime());

test("a command with {prompt} takes it as an argument, and any other takes it on stdin", () => {
  const ask = { role: "writer", prompt: "go", cwd: "/w", task: "acme/app#7", model: "m" } as const;
  for (const harness of ["claude-code", "codex"]) {
    const { startRun } = agentFor(harness);
    expect(startRun({ ...ask, command: ["x", "--model={model}", "{prompt}"] })).toEqual({
      argv: ["x", "--model=m", "go"],
    });
    expect(startRun({ ...ask, command: ["x", "-C", "{cwd}"] })).toEqual({ argv: ["x", "-C", "/w"], input: "go" });
  }
});

test("a run's empty folders are its own, and are gone afterwards", () => {
  const { env, remove } = emptyFolders(["TEMP", "TMP"]);
  expect(env.TEMP).not.toBe(env.TMP);
  expect(readdirSync(env.TEMP!)).toEqual([]);
  writeFileSync(join(env.TEMP!, "left.txt"), "x");
  remove();
  expect([env.TEMP!, env.TMP!].some((folder) => existsSync(folder))).toBe(false);
});

test("only Claude Code runs a factory role", () => {
  expect(["claude-code", "codex", "other"].map((name) => agentFor(name).capabilities.runsRoles)).toEqual([
    true,
    false,
    false,
  ]);
});

test("Claude Code's result names its session and the model that wrote the most", () => {
  const stdout = JSON.stringify({
    ...(JSON.parse(claudeJson("hi")) as object),
    session_id: "s-1",
    modelUsage: { "claude-haiku-4-5": { outputTokens: 2 }, "claude-sonnet-5-5": { outputTokens: 18 } },
  });
  expect(agentFor("claude-code").readResult(stdout)).toMatchObject({ model: "claude-sonnet-5-5", sessionId: "s-1" });
  expect(agentFor("claude-code").readResult(claudeJson("hi")).model).toBeUndefined();
});

test("the host measures a run whose output gives no duration", async () => {
  const stdout = JSON.stringify({ type: "result", result: "WBOARD: BLOCKED x", usage: { input_tokens: 7 } });
  setSystemTime(new Date(1_000_000));
  const done = async () => (setSystemTime(new Date(1_090_000)), { code: 0, stdout, stderr: "" });
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({ report: () => {}, process: () => ({ done: done(), kill: () => {} }) }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  expect(JSON.parse(world.toServer.at(-1) ?? "{}")).toMatchObject({
    usage: { inputTokens: 7, activeSeconds: 90, cents: 0 },
  });
});

/** logged runs a writer whose program prints `stdout` and exits 1, and returns what the host logged. */
async function logged(harness: string, stdout: string): Promise<string> {
  const lines: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    { [harness]: ["agent"] },
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 1, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness, by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  return lines.join("\n");
}

test("the host log says why spoiled output was not read", async () => {
  expect(await logged("claude-code", `${claudeJson("x")}\nstill serving`)).toContain(`reason: ${SPOILED}`);
});

test("an adapter's reason is redacted and cut before it is logged", async () => {
  // Joined so no scanner takes the made-up key for a real one.
  const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
  const read = spyOn(claudeCode, "readResult").mockReturnValue({ text: "", reason: `${key} ${"no ".repeat(200)}` });
  const line = await logged("claude-code", "");
  read.mockRestore();
  expect(line).toContain("reason: [redacted] no no");
  expect(line.length).toBeLessThan(350);
});

test("a long error code is kept, in the kind and in the logged line", async () => {
  const code = "error_max_structured_output_retries";
  const stdout = JSON.stringify({ type: "result", subtype: code, is_error: true });
  expect(await logged("claude-code", stdout)).toContain(`reason: ${code}`);
});
