import { expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { HOST_ADAPTER, hostMeta } from "@/backend/host-adapter.ts";
import { type AttemptStatus, parseAttemptReason } from "@/core/attempt.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { Transition } from "@/core/lifecycle.ts";
import { RunStore } from "@/worker/runs.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";
import { OLD_ROWS } from "./fixtures/old-run.ts";

const AT = 864_000_000;
const pilot = { userId: 42, login: "ada" };

/** fresh registers a new cloud run (or a host run) and returns the store and its record. */
function fresh(host = false) {
  const runs = new RunStore(memorySql(), () => AT + 5);
  const adapter = new FakeAdapter();
  if (host) Object.defineProperty(adapter, "id", { value: HOST_ADAPTER });
  const record = {
    ...newRecord({ pilot, task: "acme/app#7", model: "m", payer: "org", delegation: SEEDED }, adapter, AT),
  };
  runs.add(record);
  return { runs, record };
}

test("a new run has one initial attempt", () => {
  const { runs, record } = fresh();
  expect(record.attempts).toHaveLength(1);
  expect(runs.get(record.id)?.attempts[0]).toMatchObject({
    id: `${record.id}.1`,
    runId: record.id,
    ordinal: 1,
    reason: "initial",
    status: "running",
    native: { instance: "fake", strength: "none" },
    started: { adapter: "fake", harness: "claude", model: "m" },
  });
});

test("a native ID sets the attempt's session, and a second changes nothing", () => {
  const { runs, record } = fresh();
  runs.update(record.id, { nativeId: "fake_1" });
  runs.update(record.id, { nativeId: "fake_2" });
  const run = runs.get(record.id);
  expect(run?.nativeId).toBe("fake_1");
  expect(run?.attempts).toHaveLength(1);
  expect(run?.attempts[0]?.native).toEqual({ instance: "fake", session: "fake_1", strength: "strong" });
});

test("a host run's native ID is weak and its instance is login/machine", () => {
  const { runs, record } = fresh(true);
  runs.update(record.id, { nativeId: "hr_1", meta: hostMeta({ login: "ada", machine: "laptop", harness: "claude" }) });
  expect(runs.get(record.id)?.attempts[0]?.native).toEqual({
    instance: "ada/laptop",
    session: "hr_1",
    strength: "weak",
  });
});

const ENDS: [string, Transition, AttemptStatus, FailureReason | undefined][] = [
  ["completed", { state: "completed", endedBy: "adapter" }, "completed", undefined],
  ["timeout", { state: "failed", endedBy: "adapter", cause: "timeout" }, "failed", "timeout"],
  [
    "retries",
    { state: "failed", endedBy: "adapter", cause: "retries_exhausted" },
    "failed",
    "provider_recovery_exhausted",
  ],
  ["budget", { state: "stopped", endedBy: "adapter", cause: "budget_reached" }, "stopped", "budget_exhausted"],
  ["death", { state: "failed", endedBy: "adapter", cause: "session_death" }, "failed", "session_death"],
  ["person", { state: "stopped", endedBy: "stop" }, "stopped", "human_stop"],
  ["lease", { state: "lost", endedBy: "lease-expiry" }, "lost", "lease_expired"],
];

for (const [name, move, status, reason] of ENDS) {
  test(`ending a run (${name}) ends its attempt`, () => {
    const { runs, record } = fresh();
    runs.update(record.id, { move: { state: "running" } });
    runs.update(record.id, { move });
    const attempt = runs.get(record.id)?.attempts[0];
    expect(attempt?.status).toBe(status);
    expect(attempt?.endedAt).toBe(AT + 5);
    expect(attempt?.terminationReason).toBe(reason);
  });
}

test("a final run's attempt never changes again", () => {
  const { runs, record } = fresh();
  runs.update(record.id, { move: { state: "completed", endedBy: "adapter" } });
  const before = runs.get(record.id)?.attempts;
  runs.update(record.id, { nativeId: "late_1", move: { state: "failed", endedBy: "adapter" } });
  expect(runs.get(record.id)?.attempts).toEqual(before);
});

test("parseAttemptReason accepts the closed set and refuses free text", () => {
  expect(parseAttemptReason("steering_restart")).toBe("steering_restart");
  expect(() => parseAttemptReason("because")).toThrow();
});

test("old rows read with the attempt new code writes for the same run", () => {
  const sql = memorySql();
  const runs = new RunStore(sql, () => AT);
  const old = OLD_ROWS.find((row) => row.id === "ws_old_host");
  if (!old) throw new Error("fixture row missing");
  const insert = "INSERT INTO sessions (id, task, user_id, state, intent_key, started_at, detail, delegation, legacy)";
  sql.exec(
    `${insert} VALUES (?, ?, 42, ?, ?, ?, ?, ?, ?)`,
    old.id,
    old.task,
    old.state,
    old.intentKey,
    old.detail.startedAt as number,
    JSON.stringify(old.detail),
    old.delegation,
    old.legacy,
  );
  const read = runs.get(old.id);
  expect(read?.attempts).toEqual([
    {
      id: "ws_old_host.1",
      runId: "ws_old_host",
      ordinal: 1,
      reason: "initial",
      status: "running",
      startedAt: 864_000_002,
      started: { adapter: "host", harness: "claude", model: "model-a" },
      native: { instance: "ada/laptop", session: "host_1", strength: "weak" },
    },
  ]);
});

test("each run has its own attempt: a reviewer's is not the writer's", () => {
  const { runs, record } = fresh();
  const other = newRecord(
    { pilot, task: "acme/app#8", model: "m", payer: "org", delegation: SEEDED },
    new FakeAdapter(),
    AT,
  );
  runs.add(other);
  expect(other.attempts[0]?.id).not.toBe(record.attempts[0]?.id);
  expect(runs.get(other.id)?.attempts[0]?.runId).toBe(other.id);
});
