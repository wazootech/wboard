import { isTransient } from "@/backend/review-policy/pull.ts";
import { owesRecord, type ReviewRecord } from "@/backend/review-policy/record.ts";
import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { readFor } from "@/worker/review-seals.ts";
import { NoRecord, recordVerdict } from "@/worker/verdict-record.ts";

/**
 * Saving a verdict record until it lands (#326). A failed save is retried by the sweep, so the gate, once it reads
 * records, does not find a review without one.
 */

/**
 * settleRecord records a reviewer's verdict and notes on the review how that ended: `saved`, or `never` when no retry
 * could help. Any other failure leaves it due. It throws what recording threw.
 */
export async function settleRecord(deps: SyncDeps, reviewer: RunRecord, facts?: ReviewFacts): Promise<void> {
  // A deployment that keeps no verdicts records nothing, so there is nothing to note.
  if (!deps.internal.verdicts || !deps.internal.appendVerdict) return;
  const mark = (verdictRecord: "saved" | "never") => deps.internal.update(reviewer.id, { verdictRecord });
  try {
    await recordVerdict(deps, reviewer, facts);
  } catch (error) {
    if (error instanceof NoRecord) await mark("never");
    throw error;
  }
  await mark("saved");
}

/** doneAndOwed is true for a review wboard finished acting on whose record is still due. */
const doneAndOwed = (review: ReviewRecord | undefined): boolean =>
  review?.action?.stage === "done" && owesRecord(review);

/**
 * retryRecord saves the record a completed, acted-on review still owes, at most once a tick. It reads the facts again;
 * when they cannot be read for good, such as after the merge, the record says the checks were not read.
 */
export async function retryRecord(deps: SyncDeps, reviewer: RunRecord): Promise<void> {
  if (!deps.review || !doneAndOwed(reviewer.review) || deps.acted?.has(reviewer.id)) return;
  deps.acted?.add(reviewer.id);
  const reading = await readFor(deps.review, reviewer);
  if ("error" in reading && isTransient(reading.error)) return;
  await settleRecord(deps, reviewer, "facts" in reading ? reading.facts : undefined);
}
