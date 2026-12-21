import { expect, test } from "bun:test";
import { NOW } from "./fixtures/event-draft.ts";
import { PROFILE, session, spent, world } from "./fixtures/run-world.ts";

test("a person's Start logs the claim and reserved budget under their profile, minted if they had none", () => {
  const { sessions, log, minted } = world();
  sessions.add(session());
  const [claimed, reserved] = log.range(0, 10);
  expect([claimed?.kind, reserved?.kind]).toEqual(["run_claimed", "budget_reserved"]);
  expect(claimed?.detail).toEqual({ adapter: "fake", kind: "cloud" });
  expect(reserved?.detail).toEqual({ cents: 500, payer: "org" });
  expect(reserved?.actor).toEqual({ kind: "human", profile_id: PROFILE, agent_profile_id: null });
  expect(minted).toContain(42);
  expect(JSON.stringify(log.range(0, 10))).not.toContain('"ada"');
});

test("a host run's claim records the local kind", () => {
  const { sessions, log } = world();
  sessions.add(session({ adapter: "host", kind: "local" }));
  expect(log.range(0, 10)[0]?.detail).toEqual({ adapter: "host", kind: "local" });
});

test("a role run logs role name, commit, and prompt hash on claim", () => {
  const { sessions, log } = world();
  sessions.add(
    session({
      factoryRole: { name: "writer", sha: "abc123", promptHash: "sha256:def456" },
    }),
  );
  expect(log.range(0, 10)[0]?.detail).toEqual({
    adapter: "fake",
    kind: "cloud",
    role: "writer",
    role_commit: "abc123",
    role_hash: "sha256:def456",
  });
});

test("a reviewer or fixer reserved by the cron is a system actor with no profile", () => {
  const { sessions, log } = world();
  const review = { pullRequest: "https://github.com/acme/app/pull/1", round: 1, writer: "ws_0" };
  sessions.add(session({ review }));
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "i2", fixes: { ...review, reviewer: "ws_1" } }));
  const actors = log
    .range(0, 10)
    .filter((event) => event.kind !== "attempt_started")
    .map((event) => [event.kind, event.actor.kind, event.actor.profile_id]);
  expect(actors).toEqual([
    ["run_claimed", "system", null],
    ["budget_reserved", "system", null],
    ["run_claimed", "system", null],
    ["budget_reserved", "system", null],
  ]);
});

test("a run starts once when its backend ID or first move to running comes, and again after each pause", () => {
  const { sessions, log } = world();
  const started = () => log.range(0, 100).filter((event) => event.kind === "run_started").length;
  sessions.add(session());
  sessions.update("ws_1", { nativeId: "sesn_1" });
  sessions.update("ws_1", { move: { state: "running" } });
  expect(started()).toBe(1);
  sessions.add(session({ id: "ws_2", task: "acme/app#8", intentKey: "i2" }));
  sessions.update("ws_2", { move: { state: "running" } });
  sessions.update("ws_2", { nativeId: "sesn_2" });
  expect(started()).toBe(2);
});

test("the log alone rebuilds a run's states through blocked, waiting, and back to running", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "starting" }));
  for (const state of ["running", "blocked", "running", "waiting", "running", "completed"] as const)
    sessions.update("ws_1", { move: { state, endedBy: "adapter" } });
  const states = log
    .range(0, 100)
    .filter((event) => event.subject.run_id === "ws_1" && event.detail.state)
    .map((event) => event.detail.state);
  expect(states).toEqual(["running", "blocked", "running", "waiting", "running", "completed"]);
});

test("waiting and blocked log their own kinds, and heartbeats and repeated readings log nothing", () => {
  const { sessions, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  sessions.update("ws_1", { usage: { inputTokens: 1 } as never });
  sessions.update("ws_1", { move: { state: "running" } });
  expect(log.stats().count).toBe(3);
  sessions.update("ws_1", { move: { state: "waiting" } });
  sessions.update("ws_1", { move: { state: "blocked", reason: "needs a person" } });
  const [waiting, blocked] = log.range(3, 10);
  expect(waiting?.kind).toBe("run_waiting_recorded");
  expect([blocked?.kind, blocked?.activity]).toEqual(["run_activity_changed", "blocked"]);
});

test("a final spend settles the budget once; a reading while the run is live stays out of the log", () => {
  const { sessions, spend, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  spend.record(spent());
  expect(log.stats().count).toBe(3);
  spend.record(spent({ endedAt: NOW + 5 }));
  spend.record(spent({ endedAt: NOW + 5 }));
  const [settled, recorded] = log.range(3, 10);
  expect(log.stats().count).toBe(5);
  expect([settled?.kind, settled?.subject.run_id]).toEqual(["budget_settled", "ws_1"]);
  expect(recorded?.detail).toEqual({ cents: 42, payer: "org", model: "model-a", input_tokens: 10, output_tokens: 20 });
});

test("unknown usage is logged as null, never zero, and a settlement with no registered run has a null run ID", () => {
  const { sessions, spend, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  spend.record(spent({ endedAt: NOW, unknown: "usage", cents: 0, inputTokens: 0, outputTokens: 0 }));
  spend.record(spent({ session: "sesn_2", endedAt: NOW, unknown: "cents", cents: 0 }));
  const [a, b, c, d] = log.range(3, 10);
  expect(a?.detail).toEqual({ cents: null, payer: "org" });
  expect(b?.detail).toMatchObject({ cents: null, input_tokens: null, output_tokens: null });
  expect([c?.subject.run_id, c?.detail.cents]).toEqual([null, null]);
  expect(d?.detail).toMatchObject({ cents: null, input_tokens: 10, output_tokens: 20 });
});
