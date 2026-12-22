import { expect, test } from "bun:test";
import { reviewsByTask } from "@/backend/review-policy/card.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { RunRecord } from "@/core/run.ts";
import { session } from "./fixtures/run-world.ts";

const PULL = "https://github.com/acme/app/pull/5";
const action = (outcome: ReviewAction["outcome"], stage: ReviewAction["stage"] = "done"): ReviewAction => ({
  stage,
  claim: "c",
  outcome,
  reason: "why",
  at: 0,
});
const review = (acted?: ReviewAction, over: Partial<RunRecord> = {}) =>
  session({
    state: "completed",
    review: { pullRequest: PULL, round: 1, writer: "ws_0", verdict: "human", ...(acted && { action: acted }) },
    ...over,
  });
const offered = (...records: RunRecord[]) => Object.values(reviewsByTask(records))[0]?.override;

test("a card offers an override only of a finished decision against a merge", () => {
  for (const outcome of ["human", "iterate"] as const) {
    const run = review(action(outcome));
    expect(offered(run)).toBe(run.id);
  }
  for (const acted of [action("merge"), action("human", "acting"), undefined])
    expect(offered(review(acted))).toBeUndefined();
});

test("a newer review that runs or gave a verdict takes the offer; a fix or a failed one does not", () => {
  const first = review(action("iterate"), { id: "ws_1", startedAt: 1 });
  const fixes = { pullRequest: PULL, round: 1, reviewer: "ws_1" };
  const fixer = session({ id: "ws_2", intentKey: "f", startedAt: 2, state: "running", fixes });
  expect(offered(first, fixer)).toBe("ws_1");
  const bare = { pullRequest: PULL, round: 2, writer: "ws_0" };
  const failed = session({ id: "ws_3", intentKey: "r", startedAt: 3, state: "failed", review: bare });
  expect(offered(first, failed)).toBe("ws_1");
  const running = session({ id: "ws_3", intentKey: "r", startedAt: 3, state: "running", review: bare });
  expect(offered(first, running)).toBeUndefined();
  expect(offered(running, first)).toBeUndefined();
});
