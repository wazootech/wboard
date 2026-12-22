import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";

/** authoredPathsHash is the hash of the sorted, de-duplicated paths. */
export function authoredPathsHash(paths: readonly string[]): string {
  return sha256Hex(canonicalize([...new Set(paths)].sort()));
}

function scopeFields(s: SealScope) {
  return {
    repository: s.repository,
    // Added only when present, so a scope without it hashes as it always has.
    ...(s.repositoryRef !== undefined && { repositoryRef: s.repositoryRef as unknown as Canonical }),
    branch: s.branch,
    diffBase: s.diffBase,
    endRef: s.endRef,
    patchIdentity: s.patchIdentity,
    authoredPaths: [...new Set(s.authoredPaths)].sort(),
    authoredPathsHash: s.authoredPathsHash,
    attribution: s.attribution,
    observed: s.observed,
    status: s.status,
    failure: s.failure,
  };
}

/** sealFields names every hashed field of a seal, copied by name. */
export function sealFields(seal: CheckpointSeal) {
  return {
    org: seal.org,
    delegationId: seal.delegationId,
    runId: seal.runId,
    attemptId: seal.attemptId,
    parentSealId: seal.parentSealId,
    supersedesSealId: seal.supersedesSealId,
    definitionHash: seal.definitionHash,
    providerEnd: seal.providerEnd,
    scopes: seal.scopes.map(scopeFields),
    noScopeReason: seal.noScopeReason,
    capturedAt: seal.capturedAt,
  };
}

/** contentHashOf is the hash of a seal's fields other than `id` and `contentHash`, copied by name. A scope's `baselineRef` is audit only and is not hashed. */
export function contentHashOf(seal: CheckpointSeal): string {
  return sha256Hex(canonicalize(sealFields(seal)));
}
