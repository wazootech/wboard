import { authoredPathsHash } from "@/core/seal/hash.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";

/** scope builds a ready scope, with fields overridden by `over`. */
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

/** seal builds a seal with one ready scope, with fields overridden by `over`. */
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
