import { expect, test } from "bun:test";
import { runLine } from "@/commands/host.ts";
import type { HostStatus } from "@/presence/run-wire.ts";

const base: HostStatus = { type: "status", id: "r1", state: "ended", reason: "end_turn" };

test("a merge verdict logs BLOCKERS 0", () => {
  const line = runLine("r1", { ...base, review: { verdict: "merge", summary: "" } });
  expect(line).toBe("r1 ended: end_turn; verdict merge, BLOCKERS 0");
});

test("an iterate verdict logs its summary", () => {
  const line = runLine("r1", { ...base, review: { verdict: "iterate", summary: "fix the test" } });
  expect(line).toBe("r1 ended: end_turn; verdict iterate: fix the test");
});

test("a writer's report logs DONE or BLOCKED", () => {
  expect(runLine("r1", { ...base, report: { kind: "done", detail: "https://github.com/a/b/pull/1" } })).toBe(
    "r1 ended: end_turn; DONE https://github.com/a/b/pull/1",
  );
  expect(runLine("r1", { ...base, report: { kind: "blocked", detail: "need a key" } })).toBe(
    "r1 ended: end_turn; BLOCKED need a key",
  );
});

test("a run with no result keeps the old line", () => {
  expect(runLine("r1", { ...base, failed: true, reason: "boom" })).toBe("r1 failed: boom");
});
