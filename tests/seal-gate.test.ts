import { describe, expect, test } from "bun:test";
import { gate, type PullFacts } from "@/backend/review-policy/gate.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { reviewEvents } from "@/worker/review-events.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { session } from "./fixtures/run-world.ts";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const open = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
const facts = (seals: CheckpointSeal[] | undefined): PullFacts => ({
  ciGreen: true,
  requiredChecks: 1,
  mergeable: true,
  paths: ["src/a.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  head: HEAD,
  truncated: false,
  ...(seals && { settlement: settlementFor(seals, HEAD, 10) }),
});
const at = (endRef: string, over: Partial<CheckpointSeal["scopes"][number]> = {}) => [
  seal({ scopes: [scope({ endRef, ...over })] }),
];
const refusal = (seals: CheckpointSeal[] | undefined, verdict: "merge" | "iterate" | "human" = "merge") =>
  gate(verdict, facts(seals), open);

describe("the merge gate reads the writer's seal (#312)", () => {
  test("a settled seal at the reviewed head merges", () => {
    expect(refusal(at(HEAD)).outcome).toBe("merge");
  });

  test("no seal, an older head, unsettled or failed seals, and an unknown settlement go to a person", () => {
    const cases: [CheckpointSeal[] | undefined, string][] = [
      [[], "evidence_unsettled: no seal for this run (it predates seals)"],
      [at(OLD), "evidence_unsettled: no seal for this head (o/r)"],
      [at(HEAD, { status: "missing", failure: "github_unavailable" }), "evidence_unsettled: provider_completed (o/r)"],
      [at(HEAD, { status: "error", failure: "diff_incomplete" }), "evidence_unsettled: settlement_failed (o/r)"],
      [
        [seal({ scopes: [scope({ status: "error", failure: "diff_incomplete", endRef: null, patchIdentity: null })] })],
        "evidence_unsettled: settlement_failed (o/r)",
      ],
      [undefined, "evidence_unsettled: settlement unknown"],
    ];
    for (const [seals, reason] of cases)
      expect(refusal(seals)).toEqual({ outcome: "human", reason, failureReason: "evidence_unsettled" });
  });

  test("only a MERGE reads the seal: iterate and human are unchanged", () => {
    expect(refusal(at(OLD), "iterate").outcome).toBe("iterate");
    expect(refusal(undefined, "human").reason).toBe("the reviewer asked for a person");
  });

  test("one unsettled scope among settled ones keeps the gate closed and is named", () => {
    const two = seal({
      scopes: [
        scope({ repository: "o/a", endRef: HEAD }),
        scope({ repository: "o/b", endRef: HEAD, status: "missing", failure: "github_unavailable" }),
      ],
    });
    expect(refusal([two])).toEqual({
      outcome: "human",
      reason: "evidence_unsettled: provider_completed (o/b)",
      failureReason: "evidence_unsettled",
    });
  });

  test("a fixer's push stales the writer's seal; the fixer's own seal at the new head settles it", () => {
    const writer = seal({ id: "w", runId: "w", scopes: [scope({ endRef: OLD })] });
    expect(settlementFor([writer], HEAD, 10)).toMatchObject({ bound: false, unsettled: ["o/r"] });
    expect(refusal([writer]).reason).toStartWith("evidence_unsettled");
    const fixer = seal({ id: "f", runId: "f", scopes: [scope({ endRef: HEAD })] });
    expect(refusal([fixer]).outcome).toBe("merge");
  });

  test("a superseded seal is ignored", () => {
    const first = seal({
      id: "s1",
      scopes: [scope({ endRef: HEAD, status: "missing", failure: "github_unavailable" })],
    });
    const next = seal({ id: "s2", supersedesSealId: "s1", capturedAt: 2, scopes: [scope({ endRef: HEAD })] });
    expect(refusal([first, next]).outcome).toBe("merge");
  });

  test("the gate_decided event names evidence_unsettled, not merge_gate_blocked", () => {
    const before = session({});
    const review = { pullRequest: "p", round: 1, writer: "w" };
    const base = { stage: "done" as const, claim: "c", at: 1 };
    const after = (reason: string) => ({
      ...before,
      review: { ...review, action: { ...base, outcome: "human" as const, reason } },
    });
    const blocked = reviewEvents(before, after("evidence_unsettled: no seal for this head (o/r)"));
    expect(blocked[0]?.over.failure_reason).toBe("evidence_unsettled");
    const other = reviewEvents(before, after("the reviewer passed it; auto-merge is off"));
    expect(other[0]?.over.failure_reason).toBe("merge_gate_blocked");
  });
});
