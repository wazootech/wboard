import { expect, test } from "bun:test";
import { readFixer, readReviewer } from "@/backend/review-policy/record.ts";
import type { RunRecord } from "@/core/run.ts";
import { PROFILE, session, world } from "./fixtures/run-world.ts";

const ends = (log: ReturnType<typeof world>["log"]) =>
  log.range(0, 100).filter((event) => event.terminal_code && event.kind.startsWith("run_"));

test("a lease lapse, a stop, and each machine cause log their failure reason and actor", () => {
  const { sessions, log } = world();
  const run = (n: number, over: Partial<RunRecord> = {}) =>
    sessions.add(session({ id: `ws_${n}`, task: `acme/app#${n}`, intentKey: `i${n}`, state: "running", ...over }));
  const cases = [
    { state: "lost", endedBy: "lease-expiry" },
    { state: "stopped", endedBy: "stop" },
    { state: "failed", endedBy: "adapter", cause: "retries_exhausted" },
    { state: "failed", endedBy: "adapter", cause: "timeout" },
    { state: "failed", endedBy: "adapter", cause: "budget_reached" },
    { state: "failed", endedBy: "adapter", cause: "session_death" },
    { state: "failed", endedBy: "adapter", reason: "the session never started" },
    { state: "completed", endedBy: "release" },
  ] as const;
  cases.forEach((move, n) => {
    run(n + 1);
    sessions.update(`ws_${n + 1}`, { move });
  });
  expect(
    ends(log).map((event) => [event.kind, event.failure_reason, event.actor.kind, event.actor.profile_id]),
  ).toEqual([
    ["run_lost", "lease_expired", "system", null],
    ["run_stopped", "human_stop", "human", PROFILE],
    ["run_failed", "provider_recovery_exhausted", "system", null],
    ["run_failed", "timeout", "system", null],
    ["run_failed", "budget_exhausted", "system", null],
    ["run_failed", "session_death", "system", null],
    ["run_failed", null, "system", null],
    ["run_completed", null, "system", null],
  ]);
});

test("the readers carry a machine cause from the backend's status, not from prose", () => {
  const review = { pullRequest: "https://github.com/acme/app/pull/1", round: 1, writer: "ws_0" };
  const retries = readReviewer(review, { state: "idle", reason: "retries_exhausted" }).move;
  expect(retries).toMatchObject({ state: "failed", cause: "retries_exhausted" });
  expect(readReviewer(review, { state: "idle", reason: "budget_reached" }).move.cause).toBe("budget_reached");
  expect(readReviewer(review, { state: "ended" }).move.cause).toBeUndefined();
  expect(readFixer({ state: "idle", reason: "budget_reached" }).cause).toBe("budget_reached");
  expect(readFixer({ state: "ended", failed: true, reason: "error" }).cause).toBe("session_death");
  expect(readFixer({ state: "ended" }).cause).toBeUndefined();
});

test("a segment marker holds none of the next event's terminal code, failure reason, or activity", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running" }));
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "i2", state: "running" }));
  sessions.update("ws_1", { move: { state: "lost", endedBy: "lease-expiry" } });
  sessions.add(session({ id: "ws_3", task: "acme/app#9", intentKey: "i3", state: "running" }));
  sessions.update("ws_2", { move: { state: "blocked" } });
  const markers = log.range(0, 20).filter((event) => event.kind === "run_segment_started");
  expect(markers).toHaveLength(2);
  for (const marker of markers) {
    expect([marker.terminal_code, marker.failure_reason, marker.activity, marker.definition_hash]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(marker.subject.work_item).toBe(marker.subject.run_id === "ws_1" ? "acme/app#7" : "acme/app#8");
  }
  expect(ends(log)).toHaveLength(1);
  expect(markers[0]?.detail).toEqual({ from_seq: 4, to_seq: 6 });
});

test("a failed append rolls back a claim, an update, and a spend record", () => {
  const { sessions, spend, sql } = world();
  const refuse = (kind: string) =>
    sql.exec(
      `CREATE TRIGGER no_${kind} BEFORE INSERT ON events WHEN NEW.kind = '${kind}' BEGIN SELECT RAISE(ABORT, 'no'); END`,
    );
  refuse("budget_reserved");
  expect(() => sessions.add(session())).toThrow();
  expect(sessions.get("ws_1")).toBeUndefined();
  sql.exec("DROP TRIGGER no_budget_reserved");
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  refuse("run_waiting_recorded");
  expect(() => sessions.update("ws_1", { move: { state: "waiting" } })).toThrow();
  expect(sessions.get("ws_1")?.state).toBe("running");
  refuse("budget_settled");
  const final = { session: "sesn_1", task: "acme/app#7", userId: 42, login: "ada", payer: "org" as const };
  const line = { ...final, model: "m", harness: "h", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 };
  const record = { ...line, cacheWriteTokens: 0, activeSeconds: 1, cents: 1, startedAt: 1, endedAt: 2 };
  expect(() => spend.record(record)).toThrow();
  expect(spend.recent()).toEqual([]);
});
