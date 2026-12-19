import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { retriesOf } from "@/core/delegation/retries.ts";
import type { DelegationId, DelegationSpend } from "@/core/delegation/types.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";

/**
 * delegationSpend sums what the runs under one delegation cost: ended runs at their actual cost, failed ones included,
 * and live runs at their cap, so parallel runs cannot overshoot. A host run reserves nothing, since the person's
 * subscription pays and the round cap bounds it (#256). An ended run with no usage reading counts in `unknownRuns`;
 * a cloud run that started is then settled at its cap, so the total is a ceiling on what it may have cost.
 */
export function delegationSpend(id: DelegationId, ceilingCents: number, runs: RunRecord[]): DelegationSpend {
  const mine = runs.filter((run) => run.delegation === id);
  let settledCents = 0;
  let reservedCents = 0;
  let unknownRuns = 0;
  let writeRuns = 0;
  let fixerRuns = 0;
  for (const run of mine) {
    if (!run.review) writeRuns++;
    if (run.fixes) fixerRuns++;
    if (!isFinal(run.state)) {
      reservedCents += run.adapter === HOST_ADAPTER ? 0 : run.budgetCents;
      continue;
    }
    if (run.usage?.cents !== undefined) settledCents += run.usage.cents;
    else {
      unknownRuns++;
      // A started cloud run with no reading may have spent its whole cap; a never-started one spent nothing.
      if (run.adapter !== HOST_ADAPTER && run.nativeId) settledCents += run.budgetCents;
    }
  }
  const remainingCents = Math.max(0, ceilingCents - settledCents - reservedCents);
  return {
    delegation: id,
    ceilingCents,
    settledCents,
    reservedCents,
    remainingCents,
    unknownRuns,
    runs: mine.length,
    writeRuns,
    fixerRuns,
    retries: retriesOf(mine),
  };
}
