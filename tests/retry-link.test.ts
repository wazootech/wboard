import { expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { retriesOf } from "@/core/delegation/retries.ts";
import type { Cause, EndedBy, RunState } from "@/core/lifecycle.ts";
import { FAILURE_REASONS, type FailureReason } from "@/core/log/enums.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { viewOf, viewText } from "@/core/delegation/view.ts";
import { exportPage } from "@/worker/export-log.ts";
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
  ["failed", undefined, "retries_exhausted", "provider_recovery_exhausted"],
  ["failed", undefined, "budget_reached", "budget_exhausted"],
  ["failed", "adapter", undefined, null],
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
    expect(link).toMatchObject({ run: second.id, retryOf: first.id, reason });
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

test("a writer after a fixer links to the earlier writer, not to the fixer", async () => {
  const w = startWorld();
  const first = await start(w);
  end(w, "completed");
  const base = newRecord({ pilot: ADA, task: TASK, model: MODEL, payer: "org" }, w.deps.adapter, w.now.at + 1);
  const fixer = { ...base, delegation: first.delegation, id: "fix1", intentKey: "fix1", fixes: { reviewer: first.id } };
  // @ts-expect-error the fixture records carry only the fields reserveStart reads
  expect(reserveStart(w.store, fixer)).toMatchObject({ kind: "new" });
  end(w, "completed");
  const second = await start(w);
  expect(second.retryOf).toBe(first.id);
});

test("a writer under a different delegation gets no retryOf", async () => {
  const w = startWorld();
  const first = await start(w);
  end(w, "completed");
  w.now.at += 120_000;
  await cloudStart(w.deps, TASK, MODEL, "org", undefined, { supersedes: first.delegation! });
  const [, second] = w.store.forTask(TASK);
  expect(second!.delegation).not.toBe(first.delegation);
  expect(second!.retryOf).toBeUndefined();
});

test("a chain of three reads in both directions", async () => {
  const w = startWorld();
  const a = await start(w);
  end(w, "failed", undefined, "timeout");
  const b = await start(w);
  end(w, "stopped", "stop");
  const c = await start(w);
  expect(retriesOf(w.store.forTask(TASK))).toEqual([
    { run: b.id, retryOf: a.id, reason: "timeout", ended: "failed" },
    { run: c.id, retryOf: b.id, reason: "human_stop", ended: "stopped" },
  ]);
});

interface Exported {
  kind: string;
  subject: { run_id: string | null };
  failure_reason: string | null;
  detail: Record<string, unknown>;
}

test("every reason a run can end with is canonical and round-trips through the export with retry_of", async () => {
  for (const [state, endedBy, cause, reason] of CASES) {
    const w = startWorld();
    const first = await start(w);
    end(w, state, endedBy, cause);
    const second = await start(w);
    const page = exportPage(w.log, "acme", `prof_${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`, 0, 1000, w.now.at);
    const events = (page ?? "")
      .split("\n")
      .filter(Boolean)
      .slice(1)
      .map((line) => JSON.parse(line) as Exported);
    if (reason) {
      expect(FAILURE_REASONS).toContain(reason);
      expect(events.map((event) => event.failure_reason)).toContain(reason);
    }
    const claimed = (id: string) => events.find((e) => e.kind === "run_claimed" && e.subject.run_id === id);
    expect(claimed(second.id)?.detail.retry_of).toBe(first.id);
    expect(claimed(first.id)?.detail).not.toHaveProperty("retry_of");
  }
});

test("the readable view lists each retry with its reason", async () => {
  const w = startWorld();
  const a = await start(w);
  end(w, "failed", undefined, "timeout");
  const b = await start(w);
  const d = w.delegations.get(b.delegation as string);
  const text = viewText(viewOf(d!, w.store.spendFor(b.delegation as `dlg_${string}`, 1000)));
  expect(text).toContain(`${b.id} retries ${a.id} (timeout)`);
});

test("the readable view tells a failed run with no cause from a completed one", async () => {
  const lines: string[] = [];
  for (const [state, endedBy] of [
    ["failed", "adapter"],
    ["completed", undefined],
  ] as const) {
    const w = startWorld();
    const a = await start(w);
    end(w, state, endedBy);
    const b = await start(w);
    const d = w.delegations.get(b.delegation as string);
    const text = viewText(viewOf(d!, w.store.spendFor(b.delegation as `dlg_${string}`, 1000)));
    lines.push(text.split("\n").find((l) => l.startsWith(`${b.id} retries ${a.id}`)) ?? "");
  }
  expect(lines[0]).toContain("(failed)");
  expect(lines[1]).toContain("(completed)");
});

test("an old row with no retryOf reads, and updating it adds none", async () => {
  const w = startWorld();
  const first = await start(w);
  expect(first.retryOf).toBeUndefined();
  const after = w.store.update(first.id, { move: { state: "completed" } });
  expect(after && "retryOf" in after).toBe(false);
});
