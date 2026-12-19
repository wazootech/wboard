import { expect, test } from "bun:test";
import { signingKey } from "@/core/delegation/sign.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { guardFor } from "@/worker/delegation-guard.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunStore } from "@/worker/runs.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const TASK = "acme/app#7";
const ID = "dlg_spend" as DelegationId;
const usage = (cents?: number) => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 0,
  ...(cents !== undefined && { cents }),
});

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey("s"), () => NOW);
  const sessions = new RunStore(
    sql,
    () => NOW,
    undefined,
    guardFor(() => delegations),
  );
  delegations.grant(signedDelegation("s", "acme", ID, TASK, NOW), ADA);
  const run = (n: string, over: Partial<RunRecord> = {}): RunRecord => ({
    ...session({ id: `ws_${n}`, intentKey: `i-${n}`, task: TASK, budgetCents: 100, ...over }),
    delegation: ID,
  });
  const spend = () => sessions.spendFor(ID, 500);
  return { delegations, sessions, run, spend };
}

test("a writer, a reviewer, and a failed fixer sum to one figure, the failed run included", () => {
  const { sessions, run, spend } = world();
  sessions.add(run("w", { state: "completed", usage: usage(120) }));
  sessions.add(run("r", { state: "completed", usage: usage(30) }));
  sessions.add(run("f", { state: "failed", usage: usage(45) }));
  expect(spend()).toEqual({
    delegation: ID,
    ceilingCents: 500,
    settledCents: 195,
    reservedCents: 0,
    remainingCents: 305,
    unknownRuns: 0,
    runs: 3,
    writeRuns: 3,
    fixerRuns: 0,
    retries: [],
  });
});

test("a live run counts its cap as reserved", () => {
  const { sessions, run, spend } = world();
  sessions.add(run("w", { state: "completed", usage: usage(120) }));
  sessions.add(run("l", { state: "running", budgetCents: 200 }));
  expect(spend()).toMatchObject({ settledCents: 120, reservedCents: 200, remainingCents: 180 });
});

test("a run with no usage counts in unknownRuns, and the total is a known subtotal", () => {
  const { sessions, run, spend } = world();
  sessions.add(run("w", { state: "completed", usage: usage(120) }));
  sessions.add(run("u", { state: "failed" }));
  expect(spend()).toMatchObject({ settledCents: 120, unknownRuns: 1, runs: 2 });
});

test("a reservation that would exceed the ceiling parks the delegation and starts no run", () => {
  const { delegations, sessions, run } = world();
  sessions.add(run("w", { state: "completed", usage: usage(450) }));
  const result = reserveStart(sessions, run("x", { state: "starting", budgetCents: 100 }), delegations);
  expect(result).toMatchObject({ kind: "refused" });
  expect(delegations.get(ID)).toMatchObject({ status: "parked", parked: { binding: "ceiling" } });
  expect(sessions.live()).toEqual([]);
  expect(delegations.get(ID)?.granted.payer.value.payer).toBe("org");
});

test("a reservation that fits is registered", () => {
  const { delegations, sessions, run } = world();
  sessions.add(run("w", { state: "completed", usage: usage(300) }));
  expect(reserveStart(sessions, run("x", { state: "starting", budgetCents: 200 }), delegations).kind).toBe("new");
  expect(delegations.get(ID)?.status).toBe("granted");
});
