import { describe, expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { PR, TASK, world } from "./fixtures/review-world.ts";

/** laterWriter is a second writer on the task's pull request, with no fixes, that has reported done. */
function laterWriter(w: ReturnType<typeof world>, id: string) {
  const base = newRecord(
    { pilot: { userId: 42, login: "ada" }, task: TASK, model: "claude-sonnet-5-5", payer: "org" },
    w.adapter,
    w.now.at,
  );
  const record = {
    ...base,
    id,
    intentKey: id,
    nativeId: id,
    state: "completed" as const,
    done: PR,
    usage: w.writer.usage ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      activeSeconds: 0,
      cents: 120,
    },
  };
  w.store.add(record);
  return record;
}

/** completeReviewer ends the task's latest reviewer with a verdict, as a sync would. */
function completeReviewer(w: ReturnType<typeof world>) {
  const reviewer = w.reviewers().at(-1)!;
  w.store.update(reviewer.id, { move: { state: "completed", endedBy: "adapter", reason: "ITERATE" } });
  return reviewer;
}

describe("a later writer on a reviewed pull request gets the next review round (#213)", () => {
  test("a writer with no fixes starts round 2 after round 1 completed", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    completeReviewer(w);
    w.store.update(w.writer.id, {});
    const later = laterWriter(w, "w_2");
    await startReview(w.deps, later, PR);
    expect(w.reviewers().map((r) => [r.review?.round, r.review?.writer, r.state])).toEqual([
      [1, w.writer.id, "completed"],
      [2, "w_2", "running"],
    ]);
  });

  test("past the last round it records a failed review for a person, once", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    completeReviewer(w);
    await startReview(w.deps, laterWriter(w, "w_2"), PR);
    completeReviewer(w);
    const third = laterWriter(w, "w_3");
    await startReview(w.deps, third, PR);
    await startReview(w.deps, third, PR);
    const rounds = w.reviewers();
    expect(rounds).toHaveLength(3);
    expect(rounds[2]).toMatchObject({
      state: "failed",
      review: { round: 3 },
      reason: "round 3 is past the last round, 2, so a person reviews",
    });
    expect(w.adapter.sessions.size).toBe(3);
  });

  test("the sweep starts a review for a later writer whose round 1 key is taken", async () => {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    completeReviewer(w);
    laterWriter(w, "w_2");
    expect(w.store.unreviewed("fake").map((r) => r.id)).toEqual(["w_2"]);
    await syncOrg(w.deps);
    expect(w.reviewers().map((r) => r.review?.round)).toEqual([1, 2]);
  });
});
