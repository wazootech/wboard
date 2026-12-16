import type { NativeStatus } from "@/backend/contract.ts";
import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { type Transition, transitionFor } from "@/core/lifecycle.ts";

/**
 * What wboard records about a reviewer session (#140). It keeps the verdict and its one-line summary, never the
 * findings above them, and what it did with the verdict (#158).
 */

/** DeployCheck is how the checks on a merge commit went: still running, all passed, or one failed or never finished. */
export type DeployCheck = "pending" | "passed" | "failed";

/**
 * ReviewAction is what wboard did with a verdict (#158). `acting` is a claim: the one sync whose claim is stored acts,
 * and every later change must carry the same claim, so racing crons act on a review once.
 */
export interface ReviewAction {
  /** stage is `acting` while one sync holds the claim, and `done` once it acted. */
  stage: "acting" | "done";
  /** claim is a random ID of the sync that acts. */
  claim: string;
  /** outcome is what the gate decided, or `human` when acting on it failed. */
  outcome: GateOutcome;
  /** reason says why, in a line a person can read on the card. */
  reason: string;
  /** at is when the claim was taken, in ms since the epoch. */
  at: number;
  /** mergeSha is the merge commit, once wboard merged the pull request. */
  mergeSha?: string;
  /** deploy is how the merge commit's checks went, once merged. */
  deploy?: DeployCheck;
  /** fixer is wboard's ID for the fixer session an ITERATE started. */
  fixer?: string;
}

/**
 * applyAction is a review record with an action applied when the claim allows it: a new claim only when there is no
 * action yet, and any other change only from the sync that holds the claim. Otherwise the record is unchanged.
 */
export function applyAction(review: ReviewRecord, action: ReviewAction): ReviewRecord {
  const current = review.action;
  const allowed = action.stage === "acting" && !current ? true : current?.claim === action.claim;
  return allowed ? { ...review, action } : review;
}

/** ReviewRecord marks a session as a reviewer: what it reviews, which round, and its verdict once it gives one. */
export interface ReviewRecord {
  /** pullRequest is the link of the pull request under review. */
  pullRequest: string;
  /** round is 1 for a pull request's first review. */
  round: number;
  /** writer is wboard's ID for the session that opened the pull request. */
  writer: string;
  /** head is the commit the reviewer was given. A merge may take only this commit; a later push needs a new review. */
  head?: string;
  /** truncated says the reviewer saw only part of the issue or the diff, so a person should decide. */
  truncated?: boolean;
  /** verdict is what the reviewer's last line decided. It is absent until then, and when the reviewer gave none. */
  verdict?: Verdict;
  /** summary is the verdict line's one-line summary of the findings. */
  summary?: string;
  /** action is what wboard did with the verdict (#158), once a sync claimed it. */
  action?: ReviewAction;
}

/**
 * awaitsAction is true for a reviewed record wboard still has to act on: no action yet, a claim not yet done, or a
 * merge whose deploy check is still pending.
 */
export function awaitsAction(review: ReviewRecord | undefined): boolean {
  if (!review?.verdict) return false;
  const action = review.action;
  return !action || action.stage === "acting" || action.deploy === "pending";
}

/** FixRecord marks a writer session started to fix a pull request after a review asked for changes (#158). */
export interface FixRecord {
  pullRequest: string;
  /** round is the review round that asked for the fix; the fixer's done report starts round + 1. */
  round: number;
  /** reviewer is wboard's ID for the reviewer session whose findings the fixer was given. */
  reviewer: string;
}

/** nextRound is the review round a writer's done report starts: 1 for a first writer, and one past a fixer's round. */
export const nextRound = (writer: { fixes?: FixRecord }): number => (writer.fixes?.round ?? 0) + 1;

/** ReviewerReading is what one reading of a reviewer session changes: its state, and its record once it has a verdict. */
export interface ReviewerReading {
  move: Transition;
  review?: ReviewRecord;
}

/**
 * readReviewer reads a reviewer session's status. A reviewer never waits for more work: once a turn ends it is done,
 * completed with its verdict, or failed when its last line held none. A session idle with no stop reason yet has not
 * run its first turn, so it reads as usual.
 */
export function readReviewer(review: ReviewRecord, status: NativeStatus): ReviewerReading {
  const turnEnded = (status.state === "idle" && status.reason !== undefined) || status.state === "ended";
  if (!turnEnded) return { move: transitionFor(status) };
  const verdict = status.review;
  if (!verdict) {
    const stopped = status.reason && status.reason !== "end_turn";
    const reason = stopped ? `the review stopped: ${status.reason}` : "the review ended without a verdict line";
    return { move: { state: "failed", endedBy: "adapter", reason } };
  }
  const reason = verdict.summary ? `${verdict.verdict}: ${verdict.summary}` : verdict.verdict;
  return {
    move: { state: "completed", endedBy: "adapter", reason },
    review: { ...review, verdict: verdict.verdict, summary: verdict.summary },
  };
}
