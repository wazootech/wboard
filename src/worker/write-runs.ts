import type { DelegationId } from "@/core/delegation/types.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { RunStore } from "@/worker/runs.ts";

/**
 * writeRunRefusal parks the delegation and returns why when a write run would pass its maximum. A reviewer takes no
 * slot, so it never refuses; the count is read from the rows, so narrowing the maximum needs no rewrite.
 */
export function writeRunRefusal(store: RunStore, delegations: DelegationStore | undefined, run: RunRecord) {
  if (!delegations || !run.delegation || run.review) return undefined;
  const id = run.delegation as DelegationId;
  const max = delegations.guard(id).effective.maxWriteRuns.value;
  const { writeRuns, fixerRuns } = store.spendFor(id, 0);
  if (writeRuns < max) return undefined;
  delegations.park(id, "write-runs", "supersede");
  return `the delegation's maximum of ${max} write runs is reached (${writeRuns - fixerRuns} authoring, ${fixerRuns} fixer); a person must supersede it`;
}

/** isWriter says whether a run is a plain writer: not a reviewer and not a fixer, so a retry can follow it. */
const isWriter = (run: RunRecord): boolean => !run.review && !run.fixes;

/**
 * predecessorOf returns the latest earlier writer under the same delegation that has ended, which a new writer retries.
 * A fixer is not a retry and a reviewer has no predecessor, so both get none (#301).
 */
export function predecessorOf(runs: RunRecord[], wanted: RunRecord): RunRecord | undefined {
  if (!isWriter(wanted) || !wanted.delegation) return undefined;
  return runs
    .filter((r) => r.delegation === wanted.delegation && r.id !== wanted.id && isWriter(r) && isFinal(r.state))
    .filter((r) => r.startedAt <= wanted.startedAt)
    .sort((a, b) => b.startedAt - a.startedAt)[0];
}
