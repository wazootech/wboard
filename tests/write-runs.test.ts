import { expect, test } from "bun:test";
import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { firstAttempt } from "@/core/attempt.ts";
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
const ID = "dlg_wr" as DelegationId;
const PR = "https://github.com/acme/app/pull/1";

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey("s"), () => NOW);
  const runs = new RunStore(
    sql,
    () => NOW,
    undefined,
    guardFor(() => delegations),
  );
  delegations.grant(signedDelegation("s", "acme", ID, TASK, NOW), ADA);
  const run = (n: string, over: Partial<RunRecord> = {}): RunRecord => ({
    ...session({ id: `ws_${n}`, intentKey: `i-${n}`, task: TASK, budgetCents: 10, state: "completed", ...over }),
    delegation: ID,
  });
  const review = { pullRequest: PR, round: 1, writer: "ws_w" };
  const fixes = { pullRequest: PR, round: 1, reviewer: "ws_r" };
  const spend = () => runs.spendFor(ID, 500);
  const start = (n: string, over: Partial<RunRecord> = {}) =>
    reserveStart(runs, run(n, { state: "starting", ...over }), delegations);
  return { delegations, runs, run, review, fixes, spend, start };
}

test("write, review, fix, review counts two write runs and one fixer", () => {
  const w = world();
  w.runs.add(w.run("w"));
  w.runs.add(w.run("r1", { review: w.review }));
  w.runs.add(w.run("f", { fixes: w.fixes }));
  w.runs.add(w.run("r2", { review: w.review }));
  expect(w.spend()).toMatchObject({ writeRuns: 2, fixerRuns: 1, runs: 4 });
});

test("a failed start stays counted, and a repeated intent adds nothing", () => {
  const w = world();
  w.runs.add(w.run("w", { state: "failed", nativeId: "" }));
  expect(w.start("x").kind).toBe("new");
  expect(w.start("x").kind).toBe("existing");
  expect(w.spend().writeRuns).toBe(2);
});

test("at the maximum the next writer is refused and the delegation parks", () => {
  const w = world();
  for (const n of ["a", "b"]) w.runs.add(w.run(n));
  w.runs.add(w.run("f", { fixes: w.fixes }));
  const writer = w.start("x");
  expect(writer.kind === "refused" && writer.reason).toBe(
    "the delegation's maximum of 3 write runs is reached (2 authoring, 1 fixer); a person must supersede it",
  );
  expect(w.delegations.get(ID)).toMatchObject({
    status: "parked",
    parked: { binding: "write-runs", decision: "supersede" },
  });
  expect(w.spend().writeRuns).toBe(3);
});

test("a fixer is refused at the maximum too", () => {
  const w = world();
  for (const n of ["a", "b", "c"]) w.runs.add(w.run(n));
  expect(w.start("x", { fixes: w.fixes }).kind).toBe("refused");
  expect(w.spend().writeRuns).toBe(3);
});

test("a reviewer still reserves at the maximum and parks nothing", () => {
  const w = world();
  for (const n of ["a", "b", "c"]) w.runs.add(w.run(n));
  expect(w.start("r", { review: w.review }).kind).toBe("new");
  expect(w.delegations.get(ID)?.status).toBe("granted");
});

test("narrowing the maximum to the count refuses the next write run and changes no count", () => {
  const w = world();
  w.runs.add(w.run("a"));
  w.delegations.narrow(ID, { term: "maxWriteRuns", to: 1, by: ADA as never });
  expect(w.start("x").kind).toBe("refused");
  expect(w.spend().writeRuns).toBe(1);
});

test("a run with two attempts counts once", () => {
  const w = world();
  const first = w.run("a");
  const first1 = firstAttempt(first);
  const second = { ...first1, id: "ws_a.2", ordinal: 2, reason: "retry" as const };
  w.runs.add({ ...first, attempts: [first1, second] });
  expect(w.spend().writeRuns).toBe(1);
});

test("a host writer and a host fixer each take a slot", () => {
  const w = world();
  w.runs.add(w.run("h1", { adapter: HOST_ADAPTER }));
  w.runs.add(w.run("h2", { adapter: HOST_ADAPTER, fixes: w.fixes }));
  expect(w.spend()).toMatchObject({ writeRuns: 2, fixerRuns: 1 });
});

test("a refusal from a live holder or a retracted delegation adds no row", () => {
  const w = world();
  w.runs.add(w.run("live", { state: "running" }));
  expect(w.start("x").kind).toBe("conflict");
  expect(w.spend().writeRuns).toBe(1);
  w.runs.update("ws_live", { move: { state: "completed", endedBy: "adapter" } });
  w.delegations.retract(ID, ADA, "done");
  expect(w.start("z").kind).toBe("refused");
  expect(w.spend().writeRuns).toBe(1);
});

test("a retry at the maximum under an open delegation stays parked, and a superseding grant counts afresh", () => {
  const w = world();
  for (const n of ["a", "b", "c"]) w.runs.add(w.run(n));
  expect(w.start("x").kind).toBe("refused");
  expect(w.start("y").kind).toBe("refused");
  expect(w.delegations.get(ID)?.status).toBe("parked");
  expect(w.spend().writeRuns).toBe(3);
  const next = "dlg_wr2" as DelegationId;
  w.delegations.grant({ ...signedDelegation("s", "acme", next, TASK, NOW), supersedes: ID }, ADA);
  expect(w.delegations.get(ID)?.status).toBe("superseded");
  expect(w.runs.spendFor(next, 500).writeRuns).toBe(0);
  const fresh = reserveStart(w.runs, { ...w.run("z", { state: "starting" }), delegation: next }, w.delegations);
  expect(fresh.kind).toBe("new");
  expect(w.runs.spendFor(next, 500).writeRuns).toBe(1);
});
