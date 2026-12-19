import { expect, test } from "bun:test";
import { blockersOf } from "@/backend/review-policy/verdict.ts";
import { runLine } from "@/host/run-line.ts";
import type { HostStatus } from "@/presence/run-wire.ts";

const base: HostStatus = { type: "status", id: "r1", state: "ended", reason: "end_turn" };

test("a merge verdict logs BLOCKERS 0", () => {
  const line = runLine("r1", { ...base, blockers: 0, review: { verdict: "merge", summary: "" } });
  expect(line).toBe("r1 ended: end_turn; verdict merge, BLOCKERS 0");
});

test("an iterate verdict logs its count and summary", () => {
  const line = runLine("r1", { ...base, blockers: 2, review: { verdict: "iterate", summary: "fix the test" } });
  expect(line).toBe("r1 ended: end_turn; verdict iterate, BLOCKERS 2: fix the test");
});

test("a human verdict logs its count and summary", () => {
  const line = runLine("r1", { ...base, blockers: 1, review: { verdict: "human", summary: "pick one" } });
  expect(line).toBe("r1 ended: end_turn; verdict human, BLOCKERS 1: pick one");
});

test("a verdict with no count line leaves the count out", () => {
  const line = runLine("r1", { ...base, review: { verdict: "iterate", summary: "fix it" } });
  expect(line).toBe("r1 ended: end_turn; verdict iterate: fix it");
});

test("a writer's report logs DONE or BLOCKED", () => {
  expect(runLine("r1", { ...base, report: { kind: "done", detail: "https://github.com/a/b/pull/1" } })).toBe(
    "r1 ended: end_turn; DONE https://github.com/a/b/pull/1",
  );
  expect(runLine("r1", { ...base, report: { kind: "blocked", detail: "need a key" } })).toBe(
    "r1 ended: end_turn; BLOCKED need a key",
  );
});

test("a failed run keeps the plain line", () => {
  expect(runLine("r1", { ...base, failed: true, reason: "boom" })).toBe("r1 failed: boom");
});

test("a normal end with no readable result says so", () => {
  expect(runLine("r1", base)).toBe("r1 ended: end_turn; no readable result line");
});

test("control characters are stripped from model-written text", () => {
  const review = { verdict: "iterate" as const, summary: "a\u001b[31mred\u0007" };
  expect(runLine("r1", { ...base, review })).toBe("r1 ended: end_turn; verdict iterate: a[31mred");
  expect(runLine("r1", { ...base, report: { kind: "done", detail: "x\u001b]0;t\u0007y" } })).toBe(
    "r1 ended: end_turn; DONE x]0;ty",
  );
});

test("blockersOf reads the count line above the verdict", () => {
  expect(blockersOf("finding\nBLOCKERS: 3\nWBOARD: REVIEW ITERATE fix")).toBe(3);
  expect(blockersOf("BLOCKERS: 0\n\nWBOARD: REVIEW MERGE\n")).toBe(0);
  expect(blockersOf("finding\nWBOARD: REVIEW ITERATE fix")).toBeUndefined();
  expect(blockersOf("BLOCKERS: many\nWBOARD: REVIEW HUMAN x")).toBeUndefined();
});
