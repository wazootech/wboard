import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { signingKey } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId } from "@/core/delegation/types.ts";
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

const SECRET = "orphan-secret";
const TASK = "acme/app#7";

function world(db?: Database) {
  const clock = { now: NOW };
  const sql = memorySql(db);
  const log = new EventLog(
    sql,
    () => "acme",
    () => clock.now,
  );
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey(SECRET), () => clock.now);
  const sessions = new RunStore(
    sql,
    () => clock.now,
    undefined,
    guardFor(() => delegations),
  );
  const grant = (id: string, over: Partial<Delegation> = {}) =>
    delegations.grant({ ...signedDelegation(SECRET, "acme", id, TASK, NOW), ...over }, ADA);
  const run = (id: string, delegation?: string, over: Partial<RunRecord> = {}): RunRecord => ({
    ...session({ id: `ws_${id}`, intentKey: `i-${id}`, task: TASK, state: "starting", ...over }),
    ...(delegation ? { delegation } : { delegation: undefined }),
  });
  return { clock, sql, delegations, sessions, grant, run };
}

test("inserting a run with no delegation, or an unknown one, fails at the store", () => {
  const { sessions, run } = world();
  expect(() => sessions.add(run("a"))).toThrow("orphan run");
  expect(() => sessions.add(run("b", "dlg_nobody"))).toThrow("orphan run");
  expect(sessions.live()).toEqual([]);
});

test("a run under a granted delegation is registered, and reserve refuses what the store would", () => {
  const { sessions, grant, run } = world();
  grant("dlg_ok");
  expect(reserveStart(sessions, run("a", "dlg_ok")).kind).toBe("new");
  expect(reserveStart(sessions, run("b"))).toMatchObject({ kind: "refused", reason: "a run needs a delegation" });
});

test("a delegation for another work item takes no run on this one", () => {
  const { sessions, grant, run } = world();
  grant("dlg_ok");
  const other = run("a", "dlg_ok", { task: "acme/app#8" });
  expect(reserveStart(sessions, other)).toMatchObject({ kind: "refused", reason: expect.stringContaining("another") });
});

test("reserving under a draft, parked, expired, retracted, or superseded delegation is refused", () => {
  const { sessions, delegations, clock, grant, run } = world();
  const refused = (id: string) => reserveStart(sessions, run(id, `dlg_${id}`)) as { kind: string; reason: string };
  delegations.draft(signedDelegation(SECRET, "acme", "dlg_draft", TASK, NOW));
  expect(refused("draft").reason).toContain("draft");
  grant("dlg_parked");
  delegations.park("dlg_parked" as DelegationId, "ceiling");
  expect(refused("parked").reason).toContain("parked");
  delegations.retract("dlg_parked" as DelegationId, ADA, "next");
  grant("dlg_retracted");
  delegations.retract("dlg_retracted" as DelegationId, ADA, "no longer wanted");
  expect(refused("retracted").reason).toContain("retracted");
  grant("dlg_old");
  grant("dlg_new", { supersedes: "dlg_old" as DelegationId });
  expect(refused("old").reason).toContain("superseded");
  expect(reserveStart(sessions, run("n", "dlg_new")).kind).toBe("new");
  grant("dlg_late", { supersedes: "dlg_new" as DelegationId });
  clock.now = NOW + 3_600_000; // fails closed at expiresAt exactly
  expect(refused("late").reason).toContain("expired");
  expect(sessions.live().map((record) => record.id)).toEqual(["ws_n"]);
});

test("updating a run under a retracted delegation to stopped succeeds", () => {
  const { sessions, delegations, grant, run } = world();
  grant("dlg_ok");
  sessions.add(run("a", "dlg_ok", { state: "running" }));
  delegations.retract("dlg_ok" as DelegationId, ADA, "stop");
  const ended = sessions.update("ws_a", { move: { state: "stopped", endedBy: "adapter", reason: "retraction" } });
  expect(ended?.state).toBe("stopped");
  expect(sessions.get("ws_a")?.delegation).toBe("dlg_ok");
});

test("a delegation whose stored terms were edited is refused, so no run starts under it", () => {
  const { sessions, sql, grant, run } = world();
  grant("dlg_ok");
  const row = sql.exec("SELECT detail FROM delegations WHERE id = 'dlg_ok'").toArray()[0];
  const detail = JSON.parse(String(row?.detail)) as Delegation;
  detail.granted.budgetCeilingCents.value = 99_999;
  sql.exec("UPDATE delegations SET detail = ? WHERE id = 'dlg_ok'", JSON.stringify(detail));
  expect(reserveStart(sessions, run("a", "dlg_ok"))).toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("signature"),
  });
  expect(sessions.live()).toEqual([]);
});

test("rows from before delegations are grandfathered as legacy, readable, and never backfilled", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, task TEXT NOT NULL, user_id INTEGER NOT NULL, state TEXT NOT NULL,
    intent_key TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
  const old = session({ id: "ws_old", intentKey: "i-old", task: TASK, state: "running", delegation: undefined });
  db.run("INSERT INTO sessions VALUES (?, ?, 42, 'running', 'i-old', 1000, ?)", [old.id, TASK, JSON.stringify(old)]);
  const { sessions, grant, run } = world(db);
  expect(sessions.get("ws_old")).toMatchObject({ id: "ws_old", legacy: true });
  expect(sessions.get("ws_old")?.delegation).toBeUndefined();
  expect(sessions.update("ws_old", { move: { state: "completed", endedBy: "release" } })?.state).toBe("completed");
  // A second start, which reruns the migration, does not mark new runs legacy.
  grant("dlg_ok");
  sessions.add(run("new", "dlg_ok"));
  const again = new RunStore(memorySql(db));
  expect(again.get("ws_old")?.legacy).toBe(true);
  expect(again.get("ws_new")?.legacy).toBeUndefined();
  expect(() => again.add(run("orphan"))).toThrow("orphan run");
});
