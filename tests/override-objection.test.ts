import { expect, test } from "bun:test";
import { reviewsByTask } from "@/backend/review-policy/card.ts";
import { gate, type PullFacts } from "@/backend/review-policy/gate.ts";
import { HOST_ADVISORY, SWITCHED_OFF } from "@/backend/review-policy/objection.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import { DEFAULT_REVIEW_POLICY } from "@/core/definition/policy.ts";
import { storable } from "@/worker/merge-grant.ts";
import { overrideWorld, refused } from "./fixtures/override-world.ts";
import { session } from "./fixtures/run-world.ts";

const PULL = "https://github.com/acme/app/pull/5";
const card = (over: Partial<ReviewAction> = {}) => {
  const action: ReviewAction = { stage: "done", claim: "c", outcome: "human", reason: "why", at: 0, ...over };
  const review = { pullRequest: PULL, round: 1, writer: "ws_0", verdict: "human" as const, action };
  return Object.values(reviewsByTask([session({ state: "completed", review })]))[0]!;
};

test("the gate marks a policy switch as no objection, and nothing else", () => {
  const facts: PullFacts = {
    ciGreen: true,
    requiredChecks: 1,
    mergeable: true,
    paths: ["src/a.ts"],
    truncated: false,
    versionBump: true,
    deploys: true,
    round: 1,
    head: "a".repeat(40),
    settlement: { state: "evidence_settled", unsettled: [], bound: true },
  };
  const on = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
  for (const off of ["autoMerge", "deploys", "publishes"] as const) {
    const got = gate("merge", facts, { ...on, [off]: false });
    expect(got).toEqual({ outcome: "human", reason: SWITCHED_OFF[off], noObjection: true });
  }
  expect(gate("merge", { ...facts, ciGreen: false }, DEFAULT_REVIEW_POLICY)).not.toHaveProperty("noObjection");
  expect(gate("human", facts, on)).not.toHaveProperty("noObjection");
});

test("a card offers an override only where the gate had an objection", () => {
  expect(card().override).toBeDefined();
  expect(card({ mergeRefused: "expired" }).override).toBeDefined();
  expect(card({ noObjection: true }).override).toBeUndefined();
  expect(card({ mergeRefused: "no_merge" }).override).toBeUndefined();
  // An action stored without the code is judged by the exact text.
  for (const reason of Object.values(SWITCHED_OFF)) expect(card({ reason }).override).toBeUndefined();
  expect(card({ reason: `${SWITCHED_OFF.autoMerge}, with notes` }).override).toBeDefined();
});

test("off the board, only a decision that can still be recorded after a merge is listed", () => {
  expect(card({ verdictId: "vrd_1" }).overrideFor).toBeDefined();
  expect(card().overrideFor).toBeUndefined();
  expect(card({ verdictId: "vrd_1", mergeAttempted: true }).overrideFor).toBeUndefined();
  // The open pull request's override stays on its card.
  expect(card({ mergeAttempted: true }).override).toBeDefined();
});

test("a merge claim carries no objection, whatever becomes of the merge", () => {
  const sql = { exec: () => ({ toArray: () => [] }) } as unknown as Parameters<typeof storable>[0];
  const claim: ReviewAction = { stage: "acting", claim: "c", outcome: "merge", reason: "r", at: 0 };
  const stored = storable(
    sql,
    claim,
    session({}),
    () => undefined,
    () => undefined,
  );
  expect(stored?.noObjection).toBe(true);
});

test("the routes say there is nothing to override where the gate had no objection", async () => {
  const off = await overrideWorld("human", {}, [], { reason: SWITCHED_OFF.autoMerge });
  await refused(off, 409, "nothing to override: the review passed, and only auto-merge is off");
  const deploys = await overrideWorld("human", {}, [], { reason: SWITCHED_OFF.deploys });
  await refused(deploys, 409, "nothing to override: the review passed, and the gate had no objection");
});

test("a host pass is no objection unless the gate had another one, on the card and in the routes", async () => {
  expect(card({ reason: HOST_ADVISORY, noObjection: true }).override).toBeUndefined();
  expect(card({ reason: HOST_ADVISORY, noObjection: false }).override).toBeDefined();
  expect(card({ reason: HOST_ADVISORY }).override).toBeUndefined();
  const clean = await overrideWorld("human", {}, [], { reason: HOST_ADVISORY, noObjection: true });
  await refused(clean, 409, "nothing to override: the review passed, and the gate had no objection");
  const opposed = await overrideWorld("human", {}, [], { reason: HOST_ADVISORY, noObjection: false });
  expect((await opposed.send("override-gate")).status).toBe(200);
});
