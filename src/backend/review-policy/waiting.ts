import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { VerdictStatus } from "@/core/verdict/types.ts";

/** Waiting is a gate decision that waits for checks before it acts on a passed verdict (#140). */
export interface Waiting {
  /** head is the pull request's head it waits at; a new one is a new decision. */
  head: string;
  verdictId: string;
  status: VerdictStatus;
  patchIdentity?: string;
  at: number;
}

/** applyWaiting keeps one waiting decision per verdict and head, and none once a sync claimed the review. */
export function applyWaiting(review: ReviewRecord, waiting?: Waiting): ReviewRecord {
  if (!waiting) return review;
  const held = review.waiting;
  const same = held?.head === waiting.head && held.verdictId === waiting.verdictId;
  return review.action || same ? review : { ...review, waiting };
}
