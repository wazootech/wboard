import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import { type FirstRead, owesRecord, type RecordingChange } from "@/backend/review-policy/recording.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { NoRecord, recordVerdict, sealAt } from "@/worker/verdict-record.ts";

/**
 * Saving a verdict record until it lands (#326). A failed save is retried by the sweep, so the gate, once it reads
 * records, does not find a review without one.
 */

const keeps = (deps: SyncDeps) => !!deps.internal.verdicts && !!deps.internal.appendVerdict;
const note = (deps: SyncDeps, reviewer: RunRecord, recording: RecordingChange) =>
  deps.internal.update(reviewer.id, { recording });

/** attempt records from a first read and notes how that ended; a failure worth retrying leaves it due. */
async function attempt(deps: SyncDeps, reviewer: RunRecord, read: FirstRead): Promise<void> {
  try {
    await recordVerdict(deps, reviewer, read, true);
  } catch (error) {
    if (error instanceof NoRecord) await note(deps, reviewer, { state: "never", why: error.message });
    throw error;
  }
  await note(deps, reviewer, { state: "saved" });
}

/** readOf is what a record takes from this read of the pull request, and from the writer's seals now. */
export async function readOf(deps: SyncDeps, reviewer: RunRecord, facts?: ReviewFacts): Promise<FirstRead> {
  const review = reviewer.review!;
  const seals = (await deps.internal.sealsFor?.(review.writer)) ?? [];
  const checkpointId = sealAt(seals, review.head ?? "");
  // The record states the reviewed commit, so a moved head lends it no CI, and paths only for the same patch.
  const moved = facts !== undefined && facts.head !== review.head;
  const ci = (moved ? facts.reviewedCi : facts?.ci) ?? "unavailable";
  const samePatch = !!facts?.patchIdentity && facts.patchIdentity === review.patchIdentity;
  const paths = moved && !samePatch ? undefined : facts?.paths;
  return { ci, paths, checkpointId, at: deps.now() };
}

/**
 * settleRecord records a reviewer's verdict. It first keeps on the review what the record takes from this read, and
 * records nothing if that cannot be kept. It throws what reading, keeping or recording threw.
 */
export async function settleRecord(deps: SyncDeps, reviewer: RunRecord, facts?: ReviewFacts): Promise<void> {
  const review = reviewer.review;
  // A deployment that keeps no verdicts records nothing, so there is nothing to note.
  if (!keeps(deps) || !review) return;
  const read = await readOf(deps, reviewer, facts);
  // A review from before the stamp is recorded once, as before.
  if (review.verdictRecord === undefined) return recordVerdict(deps, reviewer, read);
  const kept = (await note(deps, reviewer, { firstRead: read }))?.review?.firstRead;
  if (kept) await attempt(deps, reviewer, kept);
}

/**
 * retryRecord saves the record an acted-on review still owes, at most once a tick, from the first read and without
 * reading GitHub. With no first read kept there is nothing true to record, so it is marked `never`.
 */
export async function retryRecord(deps: SyncDeps, reviewer: RunRecord): Promise<void> {
  const review = reviewer.review;
  if (!keeps(deps) || !review || !owesRecord(review) || deps.acted?.has(reviewer.id)) return;
  deps.acted?.add(reviewer.id);
  if (!review.firstRead) {
    console.error("wboard verdict:", `the first read of ${reviewer.id} was not kept`);
    return void (await note(deps, reviewer, { state: "never", why: "the first read was not kept" }));
  }
  // The time of the try sends it to the back of the queue, so one that keeps failing never blocks the others.
  await note(deps, reviewer, { triedAt: deps.now() });
  await attempt(deps, reviewer, review.firstRead);
}
