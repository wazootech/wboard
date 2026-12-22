import type { CheckState } from "@/backend/review-policy/ci.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";

/**
 * How saving a review's verdict record (#326) stands on the review. A retry builds the record from the first read kept
 * here, never from a later one, so it stores what the first try would have.
 */

/** FirstRead is what a verdict record takes from the moment it was first made, and which may differ later. */
export interface FirstRead {
  ci: CheckState;
  /** paths is every changed path, at most both sides of MAX_PATHS files; absent when the pull request was unreadable. */
  paths?: string[];
  checkpointId: string | null;
  at: number;
}

/** RecordingChange is one step of saving a record: the first read, a retry's time, or how it ended. */
export interface RecordingChange {
  firstRead?: FirstRead;
  triedAt?: number;
  state?: "saved" | "never";
  /** why says what keeps a `never` review from having a record. */
  why?: string;
}

/** owesRecord is true for a review whose verdict record is still to be saved; the sweep tries again. */
export function owesRecord(review: ReviewRecord | undefined): boolean {
  return review?.verdict !== undefined && review.verdictRecord === "due";
}

/**
 * applyRecording applies a step to a `due` review only, so a settled one never changes. The first read is set once, and
 * dropped once the record is settled.
 */
export function applyRecording(review: ReviewRecord, change: RecordingChange): ReviewRecord {
  if (review.verdictRecord !== "due") return review;
  const { firstRead, ...rest } = review;
  if (change.state) return { ...rest, verdictRecord: change.state, ...(change.why && { recordRefusal: change.why }) };
  const kept = firstRead ?? change.firstRead;
  const triedAt = change.triedAt ?? review.recordTriedAt;
  return { ...rest, ...(kept && { firstRead: kept }), ...(triedAt !== undefined && { recordTriedAt: triedAt }) };
}
