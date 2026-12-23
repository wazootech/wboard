import type { RepoRef } from "@/core/scm/types.ts";

/** CaptureStatus is how one repository's capture ended. */
export type CaptureStatus = "ready" | "missing" | "error";

/** ScopeState is a scope as read: its status, or stale once the branch moved past it. Stale is never stored. */
export type ScopeState = CaptureStatus | "stale";

/** SettlementState is where a run's evidence stands. */
export type SettlementState = "pending" | "provider_completed" | "evidence_settled" | "settlement_failed";

/** SettlementView adds not_applicable: legacy runs, pre-release runs, read-only runs. Projections return it; it is never stored. */
export type SettlementView = SettlementState | "not_applicable";

/** CaptureFailure is why a capture did not end ready. */
export type CaptureFailure = "github_unavailable" | "diff_incomplete" | "binary_unhashable" | "head_mismatch";

/** SealScope is what one run pushed to one repository. */
export interface SealScope {
  /** Lower-case owner/repo, the delegation's repo. */
  repository: string;
  /** `repository` by reference (#250). Hashed only when present. */
  repositoryRef?: RepoRef;
  /** The delegation's branch, wboard-<n>: a branch name, meaningful only inside the repository this scope refers to. */
  branch: string;
  /** Audit only, not hashed; v1 writes null. */
  baselineRef: string | null;
  /** Merge base of the three-dot compare. */
  diffBase: string | null;
  /** Branch head read back; null when nothing was pushed. */
  endRef: string | null;
  /** "wbdiff-v1:sha256:<hex>"; null when nothing was pushed. */
  patchIdentity: string | null;
  /**
   * The paths the branch changes since the merge base, lockfiles included. A later writer on an open pull request
   * pushes to the same branch, so this is the whole PR, not that run's delta.
   */
  authoredPaths: string[];
  authoredPathsHash: string;
  attribution: "three_dot_compare";
  /** Unpushed or uncommitted sandbox state was not observed. */
  observed: "pushed_refs_only";
  status: CaptureStatus;
  failure: CaptureFailure | null;
}

/** CheckpointSeal is the sealed, hash-only record of what a writer run pushed, per repository. */
export interface CheckpointSeal {
  id: string;
  org: string;
  delegationId: string;
  runId: string;
  /** The run's last attempt, `${runId}.${n}`. */
  attemptId: string | null;
  parentSealId: string | null;
  supersedesSealId: string | null;
  /** Copied from the delegation; null until #303 stamps it. */
  definitionHash: string | null;
  providerEnd: "reported" | "stopped" | "lease_expired";
  scopes: SealScope[];
  noScopeReason: "read_only_run" | null;
  capturedAt: number;
  contentHash: string;
}

/** SealSettlement is a run's settlement as projected from its seals. */
export interface SealSettlement {
  runId: string;
  sealId: string | null;
  state: SettlementState;
  scopes: { repository: string; state: ScopeState; failure: CaptureFailure | null }[];
  partial: boolean;
  /** Filled by slice G. */
  waiverId: string | null;
}
