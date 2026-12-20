import type { CheckState } from "@/backend/review-policy/ci.ts";
import type { ReviewReport } from "@/backend/review-policy/verdict.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RunId } from "@/core/verdict/ids.ts";
import type { Placement } from "@/core/verdict/producer.ts";

/** ReviewerRun is one run's identity: who ran it, with which model and harness. */
export interface ReviewerRun {
  runId: RunId;
  model: string;
  harness: string;
}

/** ReviewerInput is what a reviewer reported plus the facts around it. It holds no run record. */
export interface ReviewerInput {
  report: ReviewReport;
  review: {
    /** `owner/repo#n` of the pull request. */
    pullRequest: string;
    round: number;
    head: string;
    baseSha: string;
    /** Null when the review has no patch identity; the verdict then matches nothing. */
    patchIdentity: string | null;
    syncHash: string;
    syncBase: string;
    truncated: boolean;
  };
  cover: {
    changedPaths: string[];
    /** Paths whose whole diff block the reviewer saw; read only when diffCut is true. */
    coveredPaths: string[];
    diffCut: boolean;
    issueCut: boolean;
  };
  ci: CheckState;
  /** The task the pull request resolves, `owner/repo#n`. */
  workItem: string;
  writer: ReviewerRun & { personProfile: ProfileId };
  reviewer: ReviewerRun & { placement: Placement };
  delegationId: string | null;
  definitionHash: string | null;
  /** The seal ID, or null while provisional. */
  checkpointId: string | null;
  now: number;
}
