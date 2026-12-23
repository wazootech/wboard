import { applyAction, type ReviewAction, type ReviewRecord } from "@/backend/review-policy/record.ts";
import { applyWaiting, type Waiting } from "@/backend/review-policy/waiting.ts";
import { termsHash } from "@/core/delegation/sign.ts";
import type { MergeRefusal } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { Internal } from "@/worker/internal.ts";
import { claimsWithdrawn } from "@/worker/revocation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * A merge needs the delegation of the run that wrote the pull request to grant it (#438). The run registry checks this
 * as it stores a merge claim, so nothing comes between the check and the claim.
 */

/** WHY is what each refusal says on the card. */
const WHY: Record<MergeRefusal, string> = {
  no_writer: "the run that wrote the pull request is unknown",
  no_delegation: "the run that wrote the pull request has no delegation on record",
  unreadable: "the writer's delegation could not be read or verified",
  retracted: "the writer's delegation was retracted",
  expired: "the writer's delegation expired",
  superseded: "the writer's delegation was superseded",
  not_granted: "the writer's delegation is parked or not yet granted",
  other_work_item: "the writer's delegation is for another repository or work item",
  narrowed: "the writer's delegation was narrowed",
  no_merge: "the writer's delegation does not grant merge",
  definition: "the writer's run and its delegation do not record the same definition",
};

const ENDED = ["retracted", "expired", "superseded"] as const;

/** MergeCheck says why a run's delegation does not allow merging its pull request of `task`, or undefined if it does. */
export type MergeCheck = (writer: RunRecord | undefined, task: string) => MergeRefusal | undefined;

/** mergeCheckFor reads the writer's delegation from the store: it must verify, be granted, unchanged and grant merge. */
export function mergeCheckFor(delegations: () => DelegationStore): MergeCheck {
  return (writer, task) => {
    if (!writer) return "no_writer";
    if (!writer.delegation) return "no_delegation";
    try {
      const d = delegations().get(writer.delegation);
      if (!d) return "no_delegation";
      if (d.status !== "granted") return ENDED.find((status) => status === d.status) ?? "not_granted";
      // guard checks the signature over the granted terms.
      delegations().guard(d.id);
      const repo = task.split("#")[0];
      if (writer.task !== task || d.granted.workItem !== task || d.granted.repo !== repo) return "other_work_item";
      // The effective terms are not signed; equal to the granted ones, the signature covers them too.
      if (termsHash(d.effective) !== d.termsHash) return "narrowed";
      if (d.effective.bits.value.merge !== true) return "no_merge";
      const pin = d.granted.definitionHash;
      return pin && writer.definition?.hash === pin ? undefined : "definition";
    } catch (error) {
      console.error("wboard merge grant:", writer.id, error instanceof Error ? error.message : error);
      return "unreadable";
    }
  };
}

/** claimReview stores a claim, and answers what was stored when this claim won: the run, its action and decision. */
export async function claimReview(internal: Internal, id: string, action: ReviewAction) {
  const claimed = await internal.update(id, { act: action });
  const held = claimed?.review?.action;
  if (!claimed || held?.claim !== action.claim) return undefined;
  return { claimed, held, decision: { outcome: held.outcome, reason: held.reason } };
}

const overridden = (sql: SpendSql, id: string): boolean =>
  sql.exec("SELECT 1 FROM events WHERE kind = 'gate_overridden' AND run_id = ?", id).toArray().length > 0;

/** applyStored puts a claim on the review, or else a note that it waits: an override ends the wait, so none follows one. */
export function applyStored(sql: SpendSql, review: ReviewRecord, id: string, act?: ReviewAction, waiting?: Waiting) {
  if (act) return applyAction(review, act);
  return waiting && !overridden(sql, id) ? applyWaiting(review, waiting) : review;
}

/** afterOverride leaves a review a person overrode while it waited to that person: no merge and no fixer. */
function afterOverride(act: ReviewAction): ReviewAction {
  const { waiverId: _waived, noObjection: _none, ...kept } = act;
  const reason = "a person overrode the gate while it waited for checks";
  return { ...kept, outcome: "human", reason, mergeAttempted: false, overridden: true };
}

/**
 * storable is the claim as the registry may store it. A claim on a withdrawn waiver is dropped, so a later sweep
 * decides again (#315), and a merge claim the writer's delegation refuses becomes one for a person (#438). Every claim
 * says whether a merge will be tried for it (#439).
 */
export function storable(
  sql: SpendSql,
  act: ReviewAction | undefined,
  reviewer: RunRecord,
  run: (id: string) => RunRecord | undefined,
  check: MergeCheck,
): ReviewAction | undefined {
  if (!act || claimsWithdrawn(sql, act)) return undefined;
  if (act.stage !== "acting") return act;
  if (reviewer.review?.waiting && overridden(sql, reviewer.id)) return afterOverride(act);
  if (act.outcome !== "merge") return { ...act, mergeAttempted: false };
  let refused: MergeRefusal | undefined;
  try {
    refused = check(run(reviewer.review?.writer ?? ""), reviewer.task);
  } catch {
    refused = "unreadable";
  }
  // A merge claim is one the gate passed: a merge that then fails is no objection of the gate's (#439).
  if (!refused) return { ...act, mergeAttempted: true, noObjection: true };
  const { waiverId: _unused, ...rest } = act;
  return { ...rest, outcome: "human", reason: WHY[refused], mergeRefused: refused, mergeAttempted: false };
}
