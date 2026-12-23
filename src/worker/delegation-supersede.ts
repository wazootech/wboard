import { OPEN } from "@/core/delegation/transitions.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import { renamed } from "@/core/scm/github.ts";
import type { DelegationEvents } from "@/worker/delegation-events.ts";
import { saveDelegation } from "@/worker/delegation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { Said } from "@/core/scm/transient.ts";

/** SupersedeDeps is what superseding open delegations needs from the store. */
export interface SupersedeDeps {
  sql: SpendSql;
  events: DelegationEvents;
  /** get reads a delegation, expiring it first when its time has come. */
  get(id: string): Delegation;
  /** forTask lists a work item's delegations. */
  forTask(workItem: string): Delegation[];
  /** proven is set when a Start has just read the repository, so what forTask finds under another name is its own. */
  proven?: boolean;
}

// A stored name is no proof that the repository is the same one (#250).
const unproven = (old: Delegation) =>
  `the delegation ${old.id} was granted as ${old.granted.workItem}, which may be an earlier name of this repository; ` +
  "end that delegation, then start again";

/**
 * supersedeOpen closes the delegation `next` names, and any other open one of the very same work item name (the old
 * code could leave two), as superseded by `next`. It throws for one that is not open, is for another work item, or is
 * under another name.
 */
export function supersedeOpen(deps: SupersedeDeps, next: Delegation, by: string, at: number): void {
  const named = next.supersedes ? [next.supersedes] : [];
  const { workItem } = next.granted;
  const extra = endsOf(deps.forTask(workItem), "", workItem).filter((d) => d.delegation !== next.supersedes);
  for (const id of [...named, ...extra.map((d) => d.delegation)]) {
    const old = deps.get(id);
    if (!OPEN.includes(old.status)) throw new Said(`this delegation is ${old.status}, so it cannot be superseded`);
    // One spelled differently, or found under another name of the repository, is the same work item (#250).
    const mine = () => deps.forTask(workItem).some((d) => d.id === old.id);
    if (old.org !== next.org || (old.granted.workItem !== workItem && !mine()))
      throw new Said("a delegation supersedes only one for the same work item");
    if (!deps.proven && renamed(old.granted.workItem, workItem)) throw new Said(unproven(old));
    const done: Delegation = { ...old, status: "superseded", supersededBy: next.id };
    saveDelegation(deps.sql, done);
    deps.events.superseded(done, next.id, at, by);
  }
}

/** NOT_YOURS_TO_SUPERSEDE is the refusal when a person may not replace a work item's open delegation (#335). */
const NOT_YOURS_TO_SUPERSEDE = "only the delegator or an org owner may supersede a delegation";

/**
 * maySupersede says whether `profile` may replace a work item's delegations: an org owner may, and anyone else only
 * when every open one, which a superseding grant closes, is their own.
 */
function maySupersede(all: Delegation[], profile: ProfileId, owner: boolean): boolean {
  return owner || all.every((d) => !OPEN.includes(d.status) || d.delegator === profile);
}

/** ENDED is the refusal when the delegation a Start names is no longer open, or is another work item's. */
const ENDED = "the delegation to supersede is no longer open on this work item; start again";

/** endsOf lists what superseding `id` for the work item `task` ends: that delegation, and those of its very name. */
export function endsOf(all: Delegation[], id: string, task: string): { delegation: string; workItem: string }[] {
  return all
    .filter((d) => OPEN.includes(d.status) && (d.id === id || d.granted.workItem === task))
    .map((d) => ({ delegation: d.id, workItem: d.granted.workItem }));
}

/** Superseding is who asks to supersede, for which work item, and whether the repository was just read. */
export interface Superseding {
  profile: ProfileId;
  owner: boolean;
  task: string;
  proven?: boolean;
}

/**
 * supersedeRefusal says why `profile` may not supersede the delegation `id` among a work item's `all`, or undefined
 * when they may. A preview asks too, so the page learns that a delegation ended before the person starts.
 */
export function supersedeRefusal(all: Delegation[], id: string, by: Superseding): string | undefined {
  const { profile, owner, task, proven } = by;
  if (!maySupersede(all, profile, owner)) return NOT_YOURS_TO_SUPERSEDE;
  const named = all.find((d) => d.id === id && OPEN.includes(d.status));
  if (!named) return ENDED;
  if (!proven && renamed(named.granted.workItem, task)) return unproven(named);
  const other = all.find((d) => OPEN.includes(d.status) && d.id !== id && d.granted.workItem !== task);
  if (!other) return undefined;
  return `the delegation ${other.id}, granted as ${other.granted.workItem}, is also open here; end it, then start again`;
}
