import type { RunRecord } from "@/core/run.ts";
import type { CheckState } from "@/core/scm/check-state.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { Reading } from "@/worker/review-seals.ts";
import { named } from "@/worker/verdict-gate.ts";
import { recordVerdict } from "@/worker/verdict-record.ts";
import { readOf } from "@/worker/verdict-retry.ts";

/**
 * A passed review whose checks are cancelled or unavailable waits for them (#140). This notes that it waits, beside the
 * gate and never a step of it: the record saved for it is marked, never judged, and made again from what the decision
 * sees.
 */

/** WORST orders check states: a decision states the worst of the live head's and the reviewed commit's. */
const WORST: CheckState[] = ["red", "unavailable", "pending", "green"];

/** checksState is how the checks a merge needs stand: unavailable when the pull request could not be read. */
export function checksState(reading: Reading): CheckState {
  if ("error" in reading) return "unavailable";
  const { ci, reviewedCi } = reading.facts;
  return WORST.find((state) => state === ci || state === reviewedCi) ?? "unavailable";
}

/**
 * noteWaiting logs that a review waits for checks, naming a saved record of its verdict. The registry keeps one note
 * per head. The callers log a failure, and the next sweep goes on as it would have without this.
 */
export async function noteWaiting(deps: SyncDeps, reviewer: RunRecord, reading: Reading): Promise<void> {
  const review = reviewer.review!;
  // A review from before records were stamped (#326) is judged without one, so none is made for it here.
  if ("error" in reading || review.verdictRecord === undefined || checksState(reading) !== "unavailable") return;
  const { facts } = reading;
  await recordVerdict(deps, reviewer, await readOf(deps, reviewer, facts), true);
  const { record } = await named(deps, reviewer);
  if (!record) return;
  const patch = facts.patchIdentity ?? undefined;
  const waiting = { head: facts.head, verdictId: record.id, status: record.status, patchIdentity: patch };
  await deps.internal.update(reviewer.id, { waiting: { ...waiting, at: deps.now() } });
}
