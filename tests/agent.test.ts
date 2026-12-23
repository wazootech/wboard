import { expect, test } from "bun:test";
import { SPOILED } from "@/agent/reason.ts";
import { agentFor } from "@/agent/registry.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";

test("the harness name picks the adapter, and only one with its own promises counts", () => {
  expect(agentFor("claude-code")).toMatchObject({
    id: "claude-code",
    capabilities: { reportsUsage: true, reportsCost: true },
  });
  expect(agentFor("codex")).toMatchObject({ capabilities: { reportsUsage: true, reportsCost: false } });
  for (const other of ["aider", "constructor"])
    expect(agentFor(other)).toMatchObject({ id: other, capabilities: { reportsUsage: false, reportsCost: false } });
});

test("any other command's whole output is its final message, with no counts", () => {
  expect(agentFor("aider").readResult("done\nWBOARD: DONE x")).toEqual({ text: "done\nWBOARD: DONE x" });
});

test("a command under another name that prints Claude Code's JSON is still read", () => {
  expect(agentFor("claude-opus").readResult(claudeJson("hi"))).toMatchObject({ text: "hi", listCents: 42 });
});

test("an error result carries its reason, even with no final message", () => {
  const stdout = JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true });
  expect(agentFor("claude-code").readResult(stdout)).toEqual({ text: stdout, reason: "error_max_turns", failed: true });
});

test("spoiled output gives no text to read a report from", () => {
  const stdout = `${claudeJson("WBOARD: DONE x")}\nstill serving`;
  expect(agentFor("claude-code").readResult(stdout)).toEqual({ text: "", spoiled: true });
});

test("a run under another name ends failed on spoiled output, as a Claude Code run does", async () => {
  const stdout = `${claudeJson("WBOARD: DONE https://github.com/acme/app/pull/9")}\nstill serving`;
  const world = hostWorld(
    () => "",
    {},
    { other: ["other"] },
    () => ({
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 0, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "other", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  expect(JSON.parse(world.toServer.at(-1) ?? "{}")).toMatchObject({ failed: true, reason: SPOILED });
});
