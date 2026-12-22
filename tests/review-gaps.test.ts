import { expect, test } from "bun:test";
import { cardReview } from "@/backend/review-policy/card.ts";
import { objected } from "@/backend/review-policy/objection.ts";
import type { GateResult } from "@/backend/review-policy/gate.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";
import { absentOf, presentOf } from "@/core/scm/fact.ts";
import type { RunRecord } from "@/core/run.ts";
import { NO_MERGE, withGaps } from "@/worker/review-gaps.ts";
import type { Reading } from "@/worker/review-seals.ts";

const evaluation = { checks: presentOf("passed"), review: absentOf("none"), mergeable: presentOf(true) };
const read = (over: object = {}) => ({ facts: { evaluation: { ...evaluation, ...over } } }) as unknown as Reading;
const merge: GateResult = { outcome: "merge", reason: "passed" };
const noChecks = { ...GITHUB_PROFILE, has: GITHUB_PROFILE.has.filter((c) => c !== "checks") };

test("no gap changes nothing, and an empty list allows nothing (#251)", () => {
  const human: GateResult = { outcome: "human", reason: "stale" };
  expect(withGaps(GITHUB_PROFILE, "merge", read(), merge)).toBe(merge);
  expect(withGaps(GITHUB_PROFILE, "merge", read(), human)).toBe(human);
});

test("a gap takes a merge away, and missing evidence stays an objection (#251)", () => {
  const turned = withGaps(noChecks, "merge", read(), merge);
  expect(turned).toMatchObject({ outcome: "human", reason: NO_MERGE, noObjection: false });
  expect(turned.ask?.code).toBe("human.checks.capability_lacking");
  expect(objected(turned)).toBe(true);
});

test("a gap never touches a fixer's round, and an error goes to a person (#251)", () => {
  const iterate: GateResult = { outcome: "iterate", reason: "changes" };
  expect(withGaps(noChecks, "iterate", read(), iterate)).toBe(iterate);
  const broken = { facts: {} } as unknown as Reading;
  expect(withGaps(GITHUB_PROFILE, "merge", broken, merge).outcome).toBe("human");
});

test("the card shows what is left to decide (#251)", () => {
  const ask = { code: "human.checks.fact_absent", question: "Merge without passing checks?" };
  const action = { stage: "done", claim: "c", outcome: "human", reason: "why", at: 1, ask };
  const review = { pullRequest: "p", round: 1, writer: "w", verdict: "merge", action };
  const record = { id: "r", state: "completed", pilot: "ada", review } as unknown as RunRecord;
  expect(cardReview(record)).toMatchObject({ reason: "why", question: ask.question });
});
