import type { ReviewAction } from "@/backend/review-policy/record.ts";
import { STOPPED_ACTING, UNCONFIRMED_MERGE } from "@/core/log/override.ts";

/**
 * What a stored action says about overriding it (#439). A person overrides the gate only where it had an objection:
 * where it passed the review, and a switch or a failed merge left the merge to a person, merging agrees with it.
 */

/** SWITCHED_OFF is what the gate says when its only reason is a policy switch. */
export const SWITCHED_OFF = {
  autoMerge: "the reviewer passed it; auto-merge is off",
  deploys: "the reviewer passed it; merging deploys, and auto-merging deploys is off",
  publishes: "the reviewer passed it; it bumps a version, and auto-merging publishes is off",
} as const;

/** isSwitchedOff is true for one of those exact texts. */
export const isSwitchedOff = (reason: string): boolean => (Object.values(SWITCHED_OFF) as string[]).includes(reason);

/** HOST_ADVISORY is what the gate says of a pass by a person's own host, which only a person can merge. */
export const HOST_ADVISORY = "a host verdict is advisory; a person merges";

/**
 * objected is false when the gate had no objection, or the only refusal is a delegation that grants no merge, which is
 * a switch too. The stored code decides; an action stored without it is judged by the exact text. A host pass stores the
 * code either way, as its text is the same with and without another objection.
 */
export const objected = (action: Pick<ReviewAction, "noObjection" | "mergeRefused" | "reason">): boolean =>
  action.mergeRefused !== "no_merge" &&
  !(action.noObjection ?? (isSwitchedOff(action.reason) || action.reason === HOST_ADVISORY));

/** nothingToOverride is why an override of a decision with no objection is refused. */
export const nothingToOverride = (reason: string): string =>
  `nothing to override: the review passed, and ${reason === SWITCHED_OFF.autoMerge ? "only auto-merge is off" : "the gate had no objection"}`;

/** mayHaveMerged is true when wboard tried to merge for this action and nothing shows it did not. */
export const mayHaveMerged = ({ mergeAttempted, reason }: { mergeAttempted?: boolean; reason: string }): boolean =>
  mergeAttempted ?? [UNCONFIRMED_MERGE, STOPPED_ACTING].some((text) => reason.includes(text));
