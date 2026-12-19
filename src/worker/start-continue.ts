import { labelOf } from "@/core/delegation/bits.ts";
import { retryWithin } from "@/core/delegation/retry.ts";
import type { StartTermsView } from "@/core/delegation/start-terms.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import { reserveStart } from "@/worker/reserve.ts";
import type { StartGrantDeps, StartGrantRequest, StartResult } from "@/worker/start-grant.ts";

/** NOT_YOURS is the refusal when someone other than the delegator starts on an open delegation. */
const NOT_YOURS = "the work item's open delegation belongs to someone else; supersede it or ask them";

/**
 * continueUnder runs a Start under the work item's open delegation: a preview shows its terms, a Start inside them
 * reserves under it, and one that would widen them returns the refusal and grants nothing.
 */
export function continueUnder(
  deps: StartGrantDeps,
  request: StartGrantRequest,
  open: Delegation,
  profile: ProfileId,
): StartResult {
  const { run } = request;
  if (open.delegator !== profile) throw new Error(NOT_YOURS);
  const { effective } = open;
  const writeRuns = deps.sessions.forTask(run.task).filter((r) => r.delegation === open.id && !r.review).length;
  const continues = { delegation: open.id, writeRuns, max: effective.maxWriteRuns.value };
  const org = run.payer === "org";
  const labels = { bits: labelOf(effective.bits.value), payer: org ? "the org pays" : "you pay" };
  const view: StartTermsView = { terms: effective, termsHash: open.termsHash, labels, continues };
  if (request.preview) return { kind: "terms", ...view };
  const { remainingCents } = deps.sessions.spendFor(open.id, effective.budgetCeilingCents.value);
  const check = retryWithin(effective, { ...run, remainingCents });
  if (!check.ok) return { kind: "changed", changed: [check.term], reason: check.reason, ...view };
  return reserveStart(deps.sessions, { ...run, delegation: open.id, profile }, deps.delegations);
}
