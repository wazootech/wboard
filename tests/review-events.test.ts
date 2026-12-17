import { expect, test } from "bun:test";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { PROFILE, session, world } from "./fixtures/run-world.ts";

const review = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  pullRequest: "https://github.com/acme/app/pull/1",
  round: 2,
  writer: "ws_0",
  head: "a".repeat(40),
  ...over,
});

function reviewer() {
  const w = world();
  w.sessions.add(session({ state: "running", nativeId: "sesn_1", review: review() }));
  return w;
}

const after = (log: ReturnType<typeof world>["log"], from: number) =>
  log.range(from, 10).map((event) => [event.kind, event.detail, event.failure_reason]);

test("a verdict logs its value, round, and head SHA, once", () => {
  const { sessions, log } = reviewer();
  const base = log.stats().count;
  sessions.update("ws_1", { review: review({ verdict: "iterate" }) });
  sessions.update("ws_1", { review: review({ verdict: "iterate" }) });
  expect(after(log, base)).toEqual([
    ["verdict_recorded", { verdict: "iterate", round: 2, head_sha: "a".repeat(40) }, null],
  ]);
  const [event] = log.range(base, 1);
  expect([event?.subject.run_id, event?.subject.verdict_id, event?.actor.kind]).toEqual(["ws_1", null, "system"]);
});

test("a gate decision logs its outcome, and a person's is merge_gate_blocked", () => {
  const { sessions, log } = reviewer();
  const base = log.stats().count;
  const act = { stage: "done" as const, claim: "c", outcome: "human" as const, reason: "x", at: 1 };
  sessions.update("ws_1", { review: review({ verdict: "human" }), act: { ...act, stage: "acting" } });
  sessions.update("ws_1", { act });
  sessions.update("ws_1", { act });
  expect(after(log, base)).toEqual([
    ["verdict_recorded", { verdict: "human", round: 2, head_sha: "a".repeat(40) }, null],
    ["gate_decided", { outcome: "human" }, "merge_gate_blocked"],
  ]);
});

test("a gate decision and a merge are stamped when they were recorded, not when the reviewer ended", () => {
  const w = world();
  let now = NOW;
  const sessions = new SessionStore(
    w.sql,
    () => now,
    new RunEvents(
      w.log,
      () => PROFILE,
      () => undefined,
    ),
  );
  sessions.add(session({ state: "running", nativeId: "sesn_1", review: review({ verdict: "merge" }) }));
  const act = { stage: "done" as const, claim: "c", outcome: "merge" as const, reason: "x", at: 1 };
  sessions.update("ws_1", { act: { ...act, stage: "acting" } });
  sessions.update("ws_1", { move: { state: "completed" } });
  now += 5_000;
  sessions.update("ws_1", { act: { ...act, mergeSha: "b".repeat(40) } });
  const events = w.log.range(0, 20).filter((event) => event.kind === "gate_decided" || event.kind === "merge_recorded");
  expect(events.map((event) => event.observed_at)).toEqual([now, now]);
});

test("a gate that sends the writer back is review_send_back", () => {
  const { sessions, log } = reviewer();
  const base = log.stats().count;
  const act = { stage: "done" as const, claim: "c", outcome: "iterate" as const, reason: "x", at: 1 };
  sessions.update("ws_1", { review: review({ verdict: "iterate" }), act: { ...act, stage: "acting" } });
  sessions.update("ws_1", { act });
  expect(after(log, base).map((entry) => entry[2])).toEqual([null, "review_send_back"]);
});

test("a merge logs its SHA once, and a deploy check settling logs nothing", () => {
  const { sessions, log } = reviewer();
  sessions.update("ws_1", { review: review({ verdict: "merge" }) });
  const act = { stage: "done" as const, claim: "c", outcome: "merge" as const, reason: "x", at: 1 };
  sessions.update("ws_1", { act: { ...act, stage: "acting" } });
  const base = log.stats().count;
  sessions.update("ws_1", { act: { ...act, mergeSha: "b".repeat(40), deploy: "pending" } });
  sessions.update("ws_1", { act: { ...act, mergeSha: "b".repeat(40), deploy: "passed" } });
  expect(after(log, base)).toEqual([
    ["gate_decided", { outcome: "merge" }, null],
    ["merge_recorded", { merge_sha: "b".repeat(40) }, null],
  ]);
});
