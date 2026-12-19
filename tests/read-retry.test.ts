import { describe, expect, test } from "bun:test";
import { GitHubError } from "@/backend/review-policy/pull.ts";
import { readWithRetry } from "@/host/read-retry.ts";
import { stopRun } from "@/host/run.ts";
import type { RunRecord } from "@/core/run.ts";
import { noShowOf, restartKeyOf } from "@/worker/review-restart.ts";
import { NEVER_TAKEN } from "@/worker/host-runs.ts";

const timeout = () => Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });

function harness() {
  const lines: string[] = [];
  let beats = 0;
  const deps = {
    log: (line: string) => void lines.push(line),
    alive: () => void beats++,
    sleep: async () => {},
  };
  return { lines, beats: () => beats, deps };
}

describe("reading a reviewer's material again (#374)", () => {
  test("a timeout, then a success: reads again with one log line", async () => {
    const h = harness();
    let calls = 0;
    const value = await readWithRetry(
      () => (++calls === 1 ? Promise.reject(timeout()) : Promise.resolve("ok")),
      h.deps,
    );
    expect(value).toBe("ok");
    expect(h.lines).toHaveLength(1);
    expect(h.beats()).toBe(1);
  });

  test("three timeouts fail with the timeout as the reason", async () => {
    const h = harness();
    let calls = 0;
    const read = readWithRetry(() => (calls++, Promise.reject(timeout())), h.deps);
    await expect(read).rejects.toThrow("The operation timed out.");
    expect(calls).toBe(3);
  });

  test("a 404 fails at once", async () => {
    const h = harness();
    let calls = 0;
    const read = readWithRetry(() => (calls++, Promise.reject(new GitHubError(404, "/pulls/1"))), h.deps);
    await expect(read).rejects.toThrow("404");
    expect(calls).toBe(1);
    expect(h.lines).toHaveLength(0);
  });

  test("a stop that lands before launch is remembered", () => {
    const stopped = new Map([["hr_1", false]]);
    stopRun("hr_1", new Map(), stopped);
    expect(stopped.get("hr_1")).toBe(true);
    stopRun("hr_2", new Map(), stopped);
    expect(stopped.has("hr_2")).toBe(false);
  });
});

const record = (over: Partial<RunRecord>): RunRecord =>
  ({ id: "r", task: "o/r#1", state: "failed", startedAt: 1, ...over }) as RunRecord;

describe("a review its host never took (#374)", () => {
  const writer = record({ id: "w", state: "completed" });
  const pr = "https://github.com/o/r/pull/2";
  const failed = record({
    id: "a",
    review: { pullRequest: pr, round: 1, writer: "w" },
    reason: `the review stopped: ${NEVER_TAKEN}`,
  });

  test("is found once, and never after its restart", () => {
    expect(noShowOf(writer, pr, [writer, failed])?.id).toBe("a");
    const again = record({ id: "b", startedAt: 2, retryOf: "a", review: failed.review, reason: failed.reason });
    expect(noShowOf(writer, pr, [writer, failed, again])).toBeUndefined();
    expect(restartKeyOf(failed)).toEndWith("|again");
  });

  test("another failure is left to a person", () => {
    const other = { ...failed, reason: "the review stopped: The operation timed out." };
    expect(noShowOf(writer, pr, [writer, other])).toBeUndefined();
  });
});
