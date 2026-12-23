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
  /** seen are the heads it waited at before this one. */
  seen?: string[];
}

/** applyWaiting keeps one waiting decision per head, and none once a sync claimed the review. */
export function applyWaiting(review: ReviewRecord, waiting?: Waiting): ReviewRecord {
  if (!waiting) return review;
  const held = review.waiting;
  const noted = held && [...(held.seen ?? []), held.head];
  if (review.action || noted?.includes(waiting.head)) return review;
  return { ...review, waiting: { ...waiting, ...(noted && { seen: noted }) } };
}
