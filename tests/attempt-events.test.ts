import { expect, test } from "bun:test";
import { signingKey } from "@/core/delegation/sign.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import { EXPORT_FORMAT, type ExportHeader, exportLines, verifyExport } from "@/core/log/export.ts";
import { rebuildRuns } from "@/core/log/project.ts";
import { checkDraft } from "@/core/log/schema.ts";
import { verifyRange } from "@/core/log/verify.ts";
import type { RunRecord } from "@/core/run.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { guardFor } from "@/worker/delegation-guard.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunStore } from "@/worker/runs.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import { draft, NOW } from "./fixtures/event-draft.ts";
import { session, world } from "./fixtures/run-world.ts";

test("a claim appends run_claimed, budget_reserved and attempt_started with the attempt ID", () => {
  const { sessions, log } = world();
  sessions.add(session());
  const events = log.range(0, 10);
  expect(events.map((event) => event.kind)).toEqual(["run_claimed", "budget_reserved", "attempt_started"]);
  expect(events[2]?.subject.attempt_id).toBe("ws_1.1");
  expect(events[2]?.detail).toEqual({ ordinal: 1, start_reason: "initial" });
});

test("a completed run ends its attempt with attempt_completed, and other events keep a null attempt", () => {
  const { sessions, log } = world();
  sessions.add(session());
  sessions.update("ws_1", { move: { state: "running" } });
  sessions.update("ws_1", { move: { state: "completed", endedBy: "release" } });
  const events = log.range(0, 100);
  const end = events.find((event) => event.kind === "attempt_completed");
  const run = events.find((event) => event.kind === "run_completed");
  expect(end?.subject.attempt_id).toBe("ws_1.1");
  expect(end?.detail).toEqual({ ordinal: 1 });
  expect(end?.terminal_code).toBe(run?.terminal_code);
  expect(events.find((event) => event.kind === "run_started")?.subject.attempt_id).toBeNull();
});

test("a failed, stopped or lost run appends attempt_failed with the run's code and reason", () => {
  const cases = [
    { state: "failed", endedBy: "adapter" },
    { state: "stopped", endedBy: "stop" },
    { state: "lost", endedBy: "lease-expiry" },
  ] as const;
  for (const move of cases) {
    const { sessions, log } = world();
    sessions.add(session());
    sessions.update("ws_1", { move });
    const events = log.range(0, 100);
    const own = events.find((event) => event.kind === `run_${move.state}`);
    const end = events.find((event) => event.kind === "attempt_failed");
    expect(end?.subject.attempt_id).toBe("ws_1.1");
    expect(end?.terminal_code).toBe(move.state);
    expect(end?.failure_reason).toBe(own?.failure_reason);
  }
});

test("a failed append rolls a claim back", () => {
  const { sessions, log } = world();
  const append = log.append.bind(log);
  let n = 0;
  log.append = (d) => {
    if (++n === 3) throw new Error("log full");
    return append(d);
  };
  expect(() => sessions.add(session())).toThrow("log full");
  log.append = append;
  expect(sessions.get("ws_1")).toBeUndefined();
  expect(log.range(0, 100)).toEqual([]);
});

test("a detail key outside the list is refused for each attempt kind", () => {
  for (const kind of ["attempt_started", "attempt_completed", "attempt_failed"] as const)
    expect(() => checkDraft(draft({ kind, detail: { login: "ada" } }))).toThrow();
  expect(() =>
    checkDraft(draft({ kind: "attempt_started", detail: { ordinal: 1, start_reason: "initial" } })),
  ).not.toThrow();
});

test("a writer, a reviewer and a fixer snapshot their delegation's bits on their own attempt", () => {
  const { sql, log } = world();
  const ID = "dlg_bits" as DelegationId;
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey("s"), () => NOW);
  const granted = signedDelegation("s", "acme", ID, "acme/app#7", NOW);
  // Non-default bits, so a snapshot of the wrong delegation's bits would differ.
  const odd = { edit: false, shell: true, network: true, externalWrite: false, merge: false };
  const effective = { ...granted.effective, bits: { ...granted.effective.bits, value: odd } };
  delegations.grant({ ...granted, effective }, ADA);
  const store = new RunStore(
    sql,
    () => NOW,
    undefined,
    guardFor(() => delegations),
  );
  const bits = delegations.guard(ID).effective.bits.value;
  const review = { pullRequest: "https://github.com/acme/app/pull/1", round: 1, writer: "ws_1" };
  const runs = [
    session({ id: "ws_1", intentKey: "w", delegation: ID }),
    session({ id: "ws_2", intentKey: "r", delegation: ID, review }),
    session({ id: "ws_3", intentKey: "f", delegation: ID, fixes: { ...review, reviewer: "ws_2" } }),
  ];
  for (const run of runs) {
    const got = reserveStart(store, run, delegations);
    if (got.kind !== "new") throw new Error(got.kind);
    expect(got.session.attempts[0]?.started.ceiling).toEqual(bits);
    expect(got.session.attempts[0]?.started.effective).toEqual(bits);
    store.update(run.id, { move: { state: "completed", endedBy: "release" } });
  }
  expect(store.get("ws_3")?.attempts[0]?.started.ceiling).toEqual(bits);
});

test("a legacy run, with no delegation, has no ceiling", () => {
  const { sessions } = world();
  sessions.add(session());
  expect(sessions.get("ws_1")?.attempts[0]?.started.ceiling).toBeUndefined();
});

test("the log rebuilt for a run reads back one start and one end with the ordinal and reason", () => {
  const { sessions, log } = world();
  sessions.add(session());
  sessions.update("ws_1", { move: { state: "running" } });
  sessions.update("ws_1", { move: { state: "completed", endedBy: "release" } });
  const events = log.range(0, 100);
  const starts = events.filter((event) => event.kind === "attempt_started");
  const ends = events.filter((event) => event.kind === "attempt_completed");
  expect(starts.map((event) => event.detail)).toEqual([{ ordinal: 1, start_reason: "initial" }]);
  expect(ends.map((event) => event.detail)).toEqual([{ ordinal: 1 }]);
  expect(starts[0]?.subject.attempt_id).toBe(ends[0]?.subject.attempt_id);
  expect(rebuildRuns(events).value.get("ws_1")).toMatchObject({ state: "completed", terminal: true });
});

test("export and verification pass with the attempt events in the chain", () => {
  const { sessions, log } = world();
  sessions.add(session());
  sessions.update("ws_1", { move: { state: "running" } });
  sessions.update("ws_1", { move: { state: "failed", endedBy: "adapter" } });
  const events = log.range(0, 100);
  expect(events.map((event) => event.kind)).toContain("attempt_failed");
  const anchor = events[0]?.prev_hash ?? "";
  expect(verifyRange(events, anchor).ok).toBe(true);
  const header: ExportHeader = {
    format: EXPORT_FORMAT,
    schema_version: 1,
    org: "acme",
    from_seq: events[0]?.seq ?? 0,
    to_seq: events[events.length - 1]?.seq ?? 0,
    anchor_prev_hash: anchor,
    exported_by: ADA,
    exported_at: NOW,
  };
  expect(verifyExport(exportLines(header, events)).ok).toBe(true);
});

test("a run ends once: a second end or a late update adds no run or attempt end", () => {
  const { sessions, log } = world();
  sessions.add(session());
  sessions.update("ws_1", { move: { state: "completed", endedBy: "release" } });
  sessions.update("ws_1", { move: { state: "completed", endedBy: "release" } });
  sessions.update("ws_1", { url: "https://claude.ai/code/session_late" });
  const kinds = log.range(0, 100).map((event) => event.kind);
  expect(kinds.filter((kind) => kind === "run_completed")).toHaveLength(1);
  expect(kinds.filter((kind) => kind === "attempt_completed")).toHaveLength(1);
});

test("a run reserved with no attempts gets its first attempt, so its log has a start", () => {
  const { sql, log } = world();
  const ID = "dlg_none" as DelegationId;
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey("s"), () => NOW);
  delegations.grant(signedDelegation("s", "acme", ID, "acme/app#7", NOW), ADA);
  const events = new RunEvents(
    log,
    () => ADA,
    () => undefined,
  );
  const store = new RunStore(
    sql,
    () => NOW,
    events,
    guardFor(() => delegations),
  );
  const { attempts: _none, ...bare } = session({ delegation: ID });
  const got = reserveStart(store, bare as RunRecord, delegations);
  if (got.kind !== "new") throw new Error(got.kind);
  expect(got.session.attempts[0]?.id).toBe("ws_1.1");
  expect(log.range(0, 100).map((event) => event.kind)).toContain("attempt_started");
});
