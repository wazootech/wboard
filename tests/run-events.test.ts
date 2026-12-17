import { expect, test } from "bun:test";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { EventLog } from "@/worker/event-log.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { SpendStore } from "@/worker/spend.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const PROFILE = "prof_00000000-0000-4000-8000-000000000042";

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const events = new RunEvents(
    log,
    (userId) => (userId === 42 ? PROFILE : undefined),
    (id) => sessions.byNativeId(id)?.id,
  );
  const sessions = new SessionStore(sql, () => NOW, events);
  const spend = new SpendStore(sql, () => NOW, events);
  const kinds = () => log.range(0, 100).map((event) => event.kind);
  return { sql, log, sessions, spend, kinds };
}

const session = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  id: "ws_1",
  task: "acme/app#7",
  userId: 42,
  pilot: "ada",
  adapter: "fake",
  harness: "claude",
  model: "model-a",
  payer: "org",
  nativeId: "",
  githubActor: "ada",
  state: "starting",
  capabilities: new FakeAdapter().capabilities,
  budgetCents: 500,
  intentKey: "intent-1",
  startedAt: NOW,
  heartbeatAt: NOW,
  ...over,
});

const spent = (over: Partial<SessionSpend> = {}): SessionSpend => ({
  session: "sesn_1",
  task: "acme/app#7",
  userId: 42,
  login: "ada",
  payer: "org",
  model: "model-a",
  harness: "claude",
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 3,
  cents: 42,
  startedAt: NOW,
  ...over,
});

test("a new session logs its claim and reserved budget under the pilot's profile", () => {
  const { sessions, log } = world();
  sessions.add(session());
  const [claimed, reserved] = log.range(0, 10);
  expect([claimed?.kind, reserved?.kind]).toEqual(["run_claimed", "budget_reserved"]);
  expect(reserved?.detail).toEqual({ cents: 500, payer: "org" });
  expect(reserved?.actor).toEqual({ kind: "human", profile_id: PROFILE, agent_profile_id: null });
  expect(JSON.stringify(log.range(0, 10))).not.toContain('"ada"');
});

test("a run starts once, whether its backend ID or its running state comes first", () => {
  const { sessions, kinds } = world();
  sessions.add(session());
  sessions.update("ws_1", { nativeId: "sesn_1" });
  sessions.update("ws_1", { move: { state: "running" } });
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "intent-2" }));
  sessions.update("ws_2", { move: { state: "running" } });
  sessions.update("ws_2", { nativeId: "sesn_2" });
  expect(kinds().filter((kind) => kind === "run_started")).toHaveLength(2);
});

test("waiting, blocked, and an end log their own kinds, and a lease lapse says why", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  sessions.update("ws_1", { move: { state: "waiting" } });
  sessions.update("ws_1", { move: { state: "blocked", reason: "needs a person" } });
  sessions.update("ws_1", { move: { state: "lost", endedBy: "lease-expiry" } });
  const [, , waiting, blocked, lost] = log.range(0, 10);
  expect(waiting?.kind).toBe("run_waiting_recorded");
  expect([blocked?.kind, blocked?.activity]).toEqual(["run_activity_changed", "blocked"]);
  expect([lost?.kind, lost?.terminal_code, lost?.failure_reason]).toEqual(["run_lost", "lost", "lease_expired"]);
});

test("a stop logs a person's stop, and exhausted retries log the provider's", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running" }));
  sessions.update("ws_1", { move: { state: "stopped", endedBy: "stop" } });
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "i2", state: "running" }));
  sessions.update("ws_2", { move: { state: "failed", endedBy: "adapter", reason: "retries_exhausted" } });
  const ends = log.range(0, 10).filter((event) => event.terminal_code);
  expect(ends.map((event) => [event.kind, event.failure_reason, event.actor.kind])).toEqual([
    ["run_stopped", "human_stop", "human"],
    ["run_failed", "provider_recovery_exhausted", "system"],
  ]);
});

test("heartbeats and repeated readings log nothing", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  sessions.update("ws_1", { usage: { inputTokens: 1 } as never });
  sessions.update("ws_1", { move: { state: "running" } });
  expect(log.stats().count).toBe(2);
});

test("a final spend settles the budget once; a reading while the run is live stays out of the log", () => {
  const { sessions, spend, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  spend.record(spent());
  expect(log.stats().count).toBe(2);
  spend.record(spent({ endedAt: NOW + 5 }));
  spend.record(spent({ endedAt: NOW + 5 }));
  const [settled, recorded] = log.range(2, 10);
  expect(log.stats().count).toBe(4);
  expect([settled?.kind, settled?.subject.run_id]).toEqual(["budget_settled", "ws_1"]);
  expect(recorded?.detail).toEqual({ cents: 42, payer: "org", model: "model-a", input_tokens: 10, output_tokens: 20 });
});

test("a run that writes after other runs' events gets a segment marker naming the gap", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running" }));
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "i2", state: "running" }));
  sessions.update("ws_1", { move: { state: "waiting" } });
  const events = log.range(0, 10);
  const marker = events.find((event) => event.kind === "run_segment_started");
  expect([marker?.seq, marker?.subject.run_id, marker?.detail]).toEqual([5, "ws_1", { from_seq: 3, to_seq: 4 }]);
  expect(events.at(-1)?.kind).toBe("run_waiting_recorded");
});

test("a failed append rolls the session write back", () => {
  const { sessions, sql } = world();
  sql.exec(
    "CREATE TRIGGER no_claims BEFORE INSERT ON events WHEN NEW.kind = 'budget_reserved' BEGIN SELECT RAISE(ABORT, 'no'); END",
  );
  expect(() => sessions.add(session())).toThrow();
  expect(sessions.get("ws_1")).toBeUndefined();
});
