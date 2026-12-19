import { describe, expect, test } from "bun:test";
import { authoredPathsHash } from "@/core/seal/hash.ts";
import { CAPTURE_DEADLINE_MS, rollup, scopeStateNow, sealProblem, settlementOf } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";

export function scope(over: Partial<SealScope> = {}): SealScope {
  return {
    repository: "o/r",
    branch: "wboard-1",
    baselineRef: null,
    diffBase: "base",
    endRef: "head",
    patchIdentity: "wbdiff-v1:sha256:aa",
    authoredPaths: ["a.ts"],
    authoredPathsHash: authoredPathsHash(["a.ts"]),
    attribution: "three_dot_compare",
    observed: "pushed_refs_only",
    status: "ready",
    failure: null,
    ...over,
  };
}

export function seal(over: Partial<CheckpointSeal> = {}): CheckpointSeal {
  return {
    id: "seal_1",
    org: "o",
    delegationId: "d",
    runId: "run_1",
    attemptId: "run_1.1",
    parentSealId: null,
    supersedesSealId: null,
    definitionHash: null,
    providerEnd: "reported",
    scopes: [scope()],
    noScopeReason: null,
    capturedAt: 1,
    contentHash: "x",
    ...over,
  };
}

const missing = scope({
  repository: "o/m",
  status: "missing",
  failure: "github_unavailable",
  endRef: null,
  patchIdentity: null,
});
const early = { endedAt: 0, now: 1000 };
const late = { endedAt: 0, now: CAPTURE_DEADLINE_MS + 1 };

describe("rollup", () => {
  test("all ready settles", () => expect(rollup([scope(), scope()], early)).toBe("evidence_settled"));
  test("nothing pushed settles", () => {
    expect(rollup([scope({ endRef: null, patchIdentity: null })], early)).toBe("evidence_settled");
  });
  test("missing waits, then fails after the deadline", () => {
    expect(rollup([scope(), missing], early)).toBe("provider_completed");
    expect(rollup([scope(), missing], late)).toBe("settlement_failed");
  });
  test("error fails at once", () => {
    const error = scope({ status: "error", failure: "diff_incomplete" });
    expect(rollup([scope(), error], early)).toBe("settlement_failed");
  });
  test("empty scopes do not settle", () => expect(rollup([], early)).toBe("provider_completed"));
});

describe("settlementOf", () => {
  const ctx = { applicable: true, ...early };
  test("partial names the unsettled scope", () => {
    const s = settlementOf([seal({ scopes: [scope(), missing] })], ctx);
    expect(s).toMatchObject({ state: "provider_completed", partial: true });
    expect("scopes" in s && s.scopes.find((x) => x.state !== "ready")?.repository).toBe("o/m");
  });
  test("no scopes with a reason is not partial", () => {
    const s = settlementOf([seal({ scopes: [], noScopeReason: "read_only_run" })], ctx);
    expect(s).toMatchObject({ partial: false, state: "provider_completed" });
  });
  test("a recapture that supersedes a failed seal wins", () => {
    const failed = seal({ id: "seal_1", scopes: [scope({ status: "error", failure: "diff_incomplete" })] });
    const redo = seal({ id: "seal_2", supersedesSealId: "seal_1", capturedAt: 2 });
    expect(settlementOf([failed], ctx).state).toBe("settlement_failed");
    expect(settlementOf([failed, redo], ctx)).toMatchObject({ sealId: "seal_2", state: "evidence_settled" });
    expect(settlementOf([redo, failed], ctx)).toMatchObject({ sealId: "seal_2" });
  });
  test("not applicable and pending", () => {
    expect(settlementOf([], { ...ctx, applicable: false })).toEqual({ state: "not_applicable" });
    expect(settlementOf([], ctx).state).toBe("pending");
  });
});

describe("scopeStateNow", () => {
  test("equal head is not stale", () => expect(scopeStateNow(scope(), "head")).toBe("ready"));
  test("moved head is stale", () => expect(scopeStateNow(scope(), "other")).toBe("stale"));
  test("null endRef against an existing branch is stale", () => {
    expect(scopeStateNow(scope({ endRef: null, patchIdentity: null }), "head")).toBe("stale");
  });
  test("non-ready scopes keep their status", () => expect(scopeStateNow(missing, "x")).toBe("missing"));
});

describe("sealProblem", () => {
  test("a good seal has none", () => expect(sealProblem(seal())).toBeUndefined());
  test("refuses each shape rule", () => {
    const bad = (s: Partial<CheckpointSeal>) => sealProblem(seal(s));
    expect(bad({ scopes: [scope({ failure: "diff_incomplete" })] })).toContain("no failure");
    expect(bad({ scopes: [scope({ status: "error" })] })).toContain("needs a failure");
    expect(bad({ scopes: [scope({ patchIdentity: null })] })).toContain("go together");
    expect(bad({ scopes: [scope({ diffBase: null })] })).toContain("diffBase");
    expect(bad({ scopes: [] })).toContain("noScopeReason");
    expect(bad({ supersedesSealId: "seal_1" })).toContain("itself");
  });
});
