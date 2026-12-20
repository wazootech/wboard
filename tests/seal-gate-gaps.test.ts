import { describe, expect, test } from "bun:test";
import { gate, type PullFacts } from "@/backend/review-policy/gate.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import { type GateSettlement, settlementFor } from "@/core/seal/gate-input.ts";
import { settlementOf } from "@/core/seal/rollup.ts";
import { evidenceView } from "@/core/seal/view.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const open = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
const base: PullFacts = {
  ciGreen: true,
  requiredChecks: 1,
  mergeable: true,
  paths: ["src/a.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  head: HEAD,
  truncated: false,
};

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe("each condition of the settlement alone stops a merge (#417)", () => {
  const settled: GateSettlement = { state: "evidence_settled", unsettled: [], bound: true };
  test("the all-clear merges", () => {
    expect(gate("merge", { ...base, settlement: settled }, open).outcome).toBe("merge");
  });
  test("not settled, not bound, or something unsettled each refuse", () => {
    const cases: GateSettlement[] = [
      { ...settled, state: "provider_completed" },
      { ...settled, bound: false },
      { ...settled, unsettled: ["o/r"] },
    ];
    for (const settlement of cases) {
      const result = gate("merge", { ...base, settlement }, open);
      expect(result.outcome).toBe("human");
      expect(result.reason).toStartWith("evidence_unsettled");
    }
  });
});

describe("settlementFor reads seals the same way in any order", () => {
  const old = seal({ id: "old", capturedAt: 1, scopes: [scope({ endRef: HEAD })] });
  const replacement = seal({ id: "new", capturedAt: 5, supersedesSealId: "old", scopes: [scope({ endRef: OLD })] });
  const late = seal({ id: "late", capturedAt: 9, supersedesSealId: "old", scopes: [scope({ endRef: OLD })] });

  test("no seals is not applicable and unbound", () => {
    expect(settlementFor([], HEAD, 10)).toEqual({ state: "not_applicable", unsettled: [], bound: false });
  });

  test("a superseded seal is skipped even when captured after its replacement", () => {
    const stale = seal({ id: "stale", capturedAt: 99, scopes: [scope({ endRef: HEAD })] });
    const newer = seal({ id: "newer", capturedAt: 2, supersedesSealId: "stale", scopes: [scope({ endRef: OLD })] });
    expect(settlementFor([stale, newer], HEAD, 100)).toMatchObject({ bound: false, unsettled: ["o/r"] });
  });

  test("the answer does not depend on the order given", () => {
    const seals = [old, replacement, late];
    const forward = settlementFor(seals, HEAD, 10);
    expect(settlementFor([...seals].reverse(), HEAD, 10)).toEqual(forward);
    expect(settlementFor([late, old, replacement], HEAD, 10)).toEqual(forward);
  });

  test("the latest live seal is read, by repository, in every order", () => {
    const early = seal({ id: "e", capturedAt: 3, scopes: [scope({ repository: "o/early", endRef: OLD })] });
    const later = seal({ id: "l", capturedAt: 7, scopes: [scope({ repository: "o/later", endRef: OLD })] });
    for (const seals of permutations([early, later])) {
      expect(settlementFor(seals, HEAD, 10).unsettled).toEqual(["o/later"]);
    }
  });

  test("the seal at the head wins over a later one elsewhere", () => {
    const at = seal({ id: "at", capturedAt: 1, scopes: [scope({ endRef: HEAD })] });
    const elsewhere = seal({ id: "else", capturedAt: 8, scopes: [scope({ endRef: OLD })] });
    expect(settlementFor([elsewhere, at], HEAD, 10)).toMatchObject({ bound: true, unsettled: [] });
  });
});

describe("settlementOf and evidenceView pick the latest live seal", () => {
  const ctx = { applicable: true, endedAt: 0, now: 1 };
  const a = seal({ id: "a", runId: "ra", capturedAt: 50, scopes: [scope({ endRef: HEAD })] });
  const b = seal({
    id: "b",
    runId: "rb",
    capturedAt: 2,
    supersedesSealId: "a",
    scopes: [scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })],
  });
  const orders: CheckpointSeal[][] = [
    [a, b],
    [b, a],
  ];

  test("the superseded seal is not read, whatever its capture time or position", () => {
    for (const seals of orders) {
      expect(settlementOf(seals, ctx)).toMatchObject({ sealId: "b", state: "provider_completed" });
      const view = evidenceView({ seals, endedAt: 0, now: 1, role: "write" });
      expect(view?.state).toBe("provider_completed");
      expect(view?.unsettled).toEqual(["github_unavailable (o/r)"]);
    }
  });

  test("two live seals: the later one wins in every order, by repository", () => {
    const early = seal({ id: "e", capturedAt: 3, scopes: [scope({ repository: "o/early" })] });
    const later = seal({ id: "l", capturedAt: 7, scopes: [scope({ repository: "o/later" })] });
    for (const seals of permutations([early, later])) {
      expect(settlementOf(seals, ctx)).toMatchObject({ sealId: "l" });
      expect(evidenceView({ seals, endedAt: 0, now: 1, role: "write" })?.ready).toEqual(["o/later"]);
    }
  });

  test("the head check reads the live seal, not the superseded or the earlier live one", () => {
    const heads = { "o/r": HEAD };
    const superseded = seal({ id: "s", capturedAt: 99, scopes: [scope({ endRef: HEAD })] });
    const live = seal({ id: "v", capturedAt: 2, supersedesSealId: "s", scopes: [scope({ endRef: OLD })] });
    for (const seals of permutations([superseded, live])) {
      expect(evidenceView({ seals, endedAt: 0, now: 1, role: "write", heads })?.head).toBe("stale");
    }
    const early = seal({ id: "e", capturedAt: 3, scopes: [scope({ endRef: HEAD })] });
    const later = seal({ id: "l", capturedAt: 7, scopes: [scope({ endRef: OLD })] });
    for (const seals of permutations([early, later])) {
      expect(evidenceView({ seals, endedAt: 0, now: 1, role: "write", heads })?.head).toBe("stale");
    }
  });

  test("the view's scopes come from the live seal", () => {
    const view = evidenceView({ seals: [b, a], endedAt: 0, now: 1, role: "write", heads: { "o/r": HEAD } });
    expect(view?.nothingPushed).toBe(false);
    expect(view?.ready).toEqual([]);
  });
});
