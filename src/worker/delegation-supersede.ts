import { OPEN } from "@/core/delegation/transitions.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { DelegationEvents } from "@/worker/delegation-events.ts";
import { saveDelegation } from "@/worker/delegation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** SupersedeDeps is what superseding open delegations needs from the store. */
export interface SupersedeDeps {
  sql: SpendSql;
  events: DelegationEvents;
  /** get reads a delegation, expiring it first when its time has come. */
  get(id: string): Delegation;
  /** forTask lists a work item's delegations. */
  forTask(workItem: string): Delegation[];
}

/**
 * supersedeOpen closes the delegation `next` names, and any other open one on the work item (the old code could leave
 * two), as superseded by `next`. It throws for one that is not open or is for another work item.
 */
export function supersedeOpen(deps: SupersedeDeps, next: Delegation, by: string, at: number): void {
  const named = next.supersedes ? [next.supersedes] : [];
  const extra = deps.forTask(next.granted.workItem).filter((d) => OPEN.includes(d.status) && d.id !== next.supersedes);
  for (const id of [...named, ...extra.map((d) => d.id)]) {
    const old = deps.get(id);
    if (!OPEN.includes(old.status)) throw new Error(`a ${old.status} delegation cannot be superseded`);
    if (old.org !== next.org || old.granted.workItem !== next.granted.workItem)
      throw new Error("a delegation supersedes only one for the same work item");
    const done: Delegation = { ...old, status: "superseded", supersededBy: next.id };
    saveDelegation(deps.sql, done);
    deps.events.superseded(done, next.id, at, by);
  }
}

/** NOT_YOURS_TO_SUPERSEDE is the refusal when a person may not replace a work item's open delegation (#335). */
export const NOT_YOURS_TO_SUPERSEDE = "only the delegator or an org owner may supersede a delegation";

/**
 * maySupersede says whether `profile` may replace a work item's delegations: an org owner may, and anyone else only
 * when every open one, which a superseding grant closes, is their own.
 */
export function maySupersede(all: Delegation[], profile: ProfileId, owner: boolean): boolean {
  return owner || all.every((d) => !OPEN.includes(d.status) || d.delegator === profile);
}
