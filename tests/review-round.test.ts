import { describe, expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { SEEDED } from "./fixtures/memory-sql.ts";
import { PR, TASK, world } from "./fixtures/review-world.ts";

type World = ReturnType<typeof world>;

const USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 0,
  cents: 120,
};

/** writerRecord is a second writer on the task's pull request, with no fixes, that started a second ago. */
function writerRecord(w: World, id: string): SessionRecord {
  const pilot = { userId: 42, login: "ada" };
  const base = newRecord(
    { pilot, task: TASK, model: "claude-sonnet-5-5", payer: "org", delegation: SEEDED },
    w.adapter,
    w.now.at,
  );
  return { ...base, id, intentKey: id, nativeId: id, usage: USAGE };
}

/** laterWriter adds a second writer that reported done a second after the last review started. */
function laterWriter(w: World, id: string): SessionRecord {
  w.now.at += 1000;
  const record = { ...writerRecord(w, id), state: "completed" as const, done: PR, endedAt: w.now.at };
  w.store.add(record);
  return record;
}

/** liveWriter adds a second writer that is still running at its backend, where it has just reported done. */
function liveWriter(w: World, id: string): void {
  w.now.at += 1000;
  w.store.add({ ...writerRecord(w, id), state: "running" });
  w.adapter.sessions.set(id, {
    spec: { task: TASK, goal: "write", model: "claude-sonnet-5-5", budgetCents: 500, idempotencyKey: id },
    status: { state: "idle", reason: "end_turn", report: { kind: "done", detail: PR } },
    inbox: [],
    usage: USAGE,
  });
}

/** endReviewer ends the task's latest reviewer, as a sync would: completed with a verdict, or failed. */
function endReviewer(w: World, state: "completed" | "failed" = "completed") {
  const reviewer = w.reviewers().at(-1)!;
  w.store.update(reviewer.id, {
    move: { state, endedBy: "adapter", reason: "ITERATE" },
    usage: { ...USAGE, cents: 5 },
  });
  return reviewer;
}

/** reviewedTwice is a world whose pull request has had two completed review rounds. */
async function reviewedTwice(w: World) {
  w.finish();
  await syncOrg(w.deps);
  endReviewer(w);
  await startReview(w.deps, laterWriter(w, "w_2"), PR);
  endReviewer(w);
}

const rounds = (w: World) => w.reviewers().map((r) => [r.review?.round, r.review?.writer, r.state]);

describe("a later writer on a reviewed pull request gets the next review round (#213)", () => {
  test("a writer with no fixes starts round 2 after round 1 completed", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    endReviewer(w);
    await startReview(w.deps, laterWriter(w, "w_2"), PR);
    expect(rounds(w)).toEqual([
      [1, w.writer.id, "completed"],
      [2, "w_2", "running"],
    ]);
  });

  test("a live later writer that reports done starts round 2 at the next sync", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    endReviewer(w);
    liveWriter(w, "w_2");
    await syncOrg(w.deps);
    expect(rounds(w)).toEqual([
      [1, w.writer.id, "completed"],
      [2, "w_2", "running"],
    ]);
  });

  test("past the last round it records a failed review for a person, once", async () => {
    const w = world();
    await reviewedTwice(w);
    const third = laterWriter(w, "w_3");
    await startReview(w.deps, third, PR);
    await startReview(w.deps, third, PR);
    expect(w.reviewers()).toHaveLength(3);
    expect(w.reviewers()[2]).toMatchObject({
      state: "failed",
      review: { round: 3 },
      reason: "round 3 is past the last round, 2, so a person reviews",
    });
    expect(w.adapter.sessions.size).toBe(3);
    expect(w.store.reviews()[TASK]).toMatchObject({
      status: "needs-you",
      round: 3,
      reason: "round 3 is past the last round, 2, so a person reviews",
    });
  });

  test("the sweep starts a review for a later writer whose round 1 key is taken", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    endReviewer(w);
    laterWriter(w, "w_2");
    expect(w.store.unreviewed("fake").map((r) => r.id)).toEqual(["w_2"]);
    await syncOrg(w.deps);
    expect(w.reviewers().map((r) => r.review?.round)).toEqual([1, 2]);
  });

  test("the sweep returns each later writer at most once, even past the cap", async () => {
    let reads = 0;
    const w = world({}, { allowedModels: async () => (reads++, []) });
    await reviewedTwice(w);
    laterWriter(w, "w_3");
    laterWriter(w, "w_4");
    await syncOrg(w.deps);
    const [started, readsThen] = [w.reviewers().length, reads];
    await syncOrg(w.deps);
    await syncOrg(w.deps);
    expect(w.store.unreviewed("fake")).toEqual([]);
    expect(w.reviewers()).toHaveLength(started);
    expect(reads).toBe(readsThen);
  });

  test("a failed round 1 reviewer does not hold round 1 for a later writer", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    endReviewer(w, "failed");
    await startReview(w.deps, laterWriter(w, "w_2"), PR);
    expect(rounds(w)).toEqual([
      [1, w.writer.id, "failed"],
      [2, "w_2", "running"],
    ]);
  });

  test("a failed round 2 reviewer sends a later writer's round to a person on the card", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    endReviewer(w);
    await startReview(w.deps, laterWriter(w, "w_2"), PR);
    endReviewer(w, "failed");
    await startReview(w.deps, laterWriter(w, "w_3"), PR);
    expect(rounds(w).at(-1)).toEqual([3, "w_3", "failed"]);
    expect(w.store.reviews()[TASK]).toMatchObject({ status: "needs-you", round: 3 });
  });

  test("two writers done before any review get one review, not two", async () => {
    const w = world();
    w.store.add({ ...writerRecord(w, "w_2"), state: "completed", done: PR, endedAt: w.now.at });
    w.finish();
    await syncOrg(w.deps);
    await syncOrg(w.deps);
    expect(rounds(w)).toEqual([[1, w.writer.id, "running"]]);
    expect(w.store.unreviewed("fake")).toEqual([]);
  });
});
