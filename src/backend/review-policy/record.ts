import type { NativeStatus } from "@/backend/contract.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { type Transition, transitionFor } from "@/core/lifecycle.ts";

/**
 * What wboard records about a reviewer session (#140). It keeps the verdict and its one-line summary, never the
 * findings above them, and it does not act on the verdict: merging and iterating are slice 3.
 */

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
}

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
