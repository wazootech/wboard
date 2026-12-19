import type { DelegationId } from "@/core/delegation/types.ts";
import type { RunLog } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { DelegationGuard } from "@/worker/run-tables.ts";

/** openRuns opens the org's run registry with the guard that checks each new run's delegation (#265). */
export function openRuns(sql: SpendSql, log: RunLog, delegations: () => DelegationStore): RunStore {
  return new RunStore(sql, Date.now, log, guardFor(delegations));
}

/**
 * guardFor makes the registry's check on a new run (#265): the delegation must verify, be granted, and be for the run's
 * own work item. The store's `guard` refuses a bad signature and any other state, expiry included.
 */
export function guardFor(delegations: () => DelegationStore): DelegationGuard {
  return (id, task) => {
    const d = delegations().guard(id as DelegationId);
    if (d.granted.workItem !== task) throw new Error("the delegation is for another work item");
    return d.effective.bits.value;
  };
}
