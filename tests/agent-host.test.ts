import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { claudeCode } from "@/agent/claude-code.ts";
import { reasonLine } from "@/agent/reason.ts";
import { hostWorld, PR } from "./fixtures/host-world.ts";

// Every value is joined from parts, so no scanner takes a made-up secret for a real one.
const join = (...parts: string[]) => parts.join("");
const CODE = "error_max_structured_output_retries";
const WORDS = "correct_horse_battery";

test("every secret shape is hidden, even when its value looks like an error code", () => {
  const shapes = [
    join("sk", "-", CODE),
    join("gh", "p_", CODE),
    join("github_", "pat_", CODE),
    join("xox", "b-", CODE),
    join("Bear", "er ", CODE),
    join("https://bob:", CODE, "@host/r"),
    join("pass", "word=", CODE),
    join("pass", "word=", WORDS),
    join("gh", "p_", WORDS),
    join(WORDS, "_staple_and_more"),
    join("error_", "gh", "p_", WORDS, "_staple"),
    join("error_", "a".repeat(36)),
  ];
  for (const shape of shapes) {
    const line = reasonLine("", shape);
    expect(line).toContain("[redacted]");
    expect(line).not.toContain(CODE);
    expect(line).not.toContain(WORDS);
    expect(line).not.toContain("a".repeat(36));
  }
  expect(reasonLine("", join("AK", "IA", "ABCDEFGHIJKLMNOP"))).toBe("[redacted]");
  expect(reasonLine(CODE, CODE)).toBe(`${CODE}: ${CODE}`);
});

test("an error's kind is cut too", () => {
  expect(reasonLine("kind ".repeat(40), "")?.length).toBeLessThanOrEqual(60);
});

test("a failed run's stderr is redacted before it is logged", async () => {
  const lines: string[] = [];
  const stderr = join("boom\npass", "word=", WORDS);
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 1, stdout: "", stderr }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  expect(lines.join("\n")).toContain("stderr: boom");
  expect(lines.join("\n")).not.toContain(WORDS);
});

test("an adapter's environment never beats the host's, and its empty folders go with the run", async () => {
  const start = spyOn(claudeCode, "startRun").mockReturnValue({
    argv: ["agent"],
    env: { GH_TOKEN: "adapter", WBOARD_RUN: "adapter", OWN: "kept" },
    emptyFolders: ["TEMP"],
  });
  let given: Record<string, string> = {};
  let there = false;
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      report: () => {},
      confirm: async () => true,
      process: (_argv, _cwd, env) => {
        given = env;
        there = existsSync(env.TEMP!);
        return { done: Promise.resolve({ code: 0, stdout: "", stderr: "" }), kill: () => {} };
      },
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  const role = { kind: "reviewer", pullRequest: PR, round: 1, maxRounds: 3 } as const;
  world.deliver({ ...run, role, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  start.mockRestore();
  expect(given).toMatchObject({ GH_TOKEN: "", WBOARD_RUN: "hr_1", OWN: "kept" });
  expect(there).toBe(true);
  expect(existsSync(given.TEMP!)).toBe(false);
});
