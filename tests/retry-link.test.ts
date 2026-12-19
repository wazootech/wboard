import { expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { retriesOf } from "@/core/delegation/retries.ts";
import type { Cause, EndedBy, RunState } from "@/core/lifecycle.ts";
import { FAILURE_REASONS, type FailureReason } from "@/core/log/enums.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const ADA = { userId: 42, login: "ada" };

type World = ReturnType<typeof startWorld>;

function end(w: World, state: RunState, endedBy?: EndedBy, cause?: Cause) {
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeSeconds: 0,
    cents: 0,
  };
  for (const run of w.store.live()) w.store.update(run.id, { usage, move: { state, endedBy, cause } });
}

async function start(w: World) {
  w.now.at += 120_000;
  await cloudStart(w.deps, TASK, MODEL);
  const runs = w.store.forTask(TASK);
  return runs[runs.length - 1]!;
}

const CASES: [RunState, EndedBy | undefined, Cause | undefined, FailureReason | null][] = [
  ["failed", undefined, "timeout", "timeout"],
  ["stopped", "stop", undefined, "human_stop"],
  ["lost", "lease-expiry", undefined, "lease_expired"],
  ["failed", undefined, "session_death", "session_death"],
  ["completed", undefined, undefined, null],
];

for (const [state, endedBy, cause, reason] of CASES) {
  test(`a writer after a ${state} writer links to it with reason ${reason}`, async () => {
    const w = startWorld();
    const first = await start(w);
    end(w, state, endedBy, cause);
    const second = await start(w);
    expect(first.retryOf).toBeUndefined();
    expect(second.retryOf).toBe(first.id);
    const [link] = w.store.spendFor(second.delegation as `dlg_${string}`, 1000).retries;
    expect(link).toEqual({ run: second.id, retryOf: first.id, reason });
  });
}

test("a fixer and a reviewer get no retryOf", async () => {
  const w = startWorld();
  const first = await start(w);
  end(w, "failed", undefined, "timeout");
  const base = newRecord({ pilot: ADA, task: TASK, model: MODEL, payer: "org" }, w.deps.adapter, w.now.at + 1);
  const common = { ...base, delegation: first.delegation };
  const fixer = { ...common, id: "fix1", intentKey: "fix1", fixes: { reviewer: first.id } };
  const reviewer = { ...common, id: "rev1", intentKey: "rev1", review: {} };
  // @ts-expect-error the fixture records carry only the fields reserveStart reads
  expect(reserveStart(w.store, fixer)).toMatchObject({ kind: "new" });
  end(w, "completed");
  // @ts-expect-error the fixture records carry only the fields reserveStart reads
  reserveStart(w.store, reviewer);
  expect(w.store.get("fix1")?.retryOf).toBeUndefined();
  expect(w.store.get("rev1")?.retryOf).toBeUndefined();
});

test("a chain of three reads in both directions", async () => {
  const w = startWorld();
  const a = await start(w);
  end(w, "failed", undefined, "timeout");
  const b = await start(w);
  end(w, "stopped", "stop");
  const c = await start(w);
  expect(retriesOf(w.store.forTask(TASK))).toEqual([
    { run: b.id, retryOf: a.id, reason: "timeout" },
    { run: c.id, retryOf: b.id, reason: "human_stop" },
  ]);
});

test("every reason a run can end with is canonical and logs unchanged", async () => {
  for (const [state, endedBy, cause, reason] of CASES) {
    const w = startWorld();
    await start(w);
    end(w, state, endedBy, cause);
    if (!reason) continue;
    expect(FAILURE_REASONS).toContain(reason);
    expect(w.log.range(0, 1000).map((event) => event.failure_reason)).toContain(reason);
  }
});

test("an old row with no retryOf reads, and updating it adds none", async () => {
  const w = startWorld();
  const first = await start(w);
  expect(first.retryOf).toBeUndefined();
  const after = w.store.update(first.id, { move: { state: "completed" } });
  expect(after && "retryOf" in after).toBe(false);
});
