import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { labelOf } from "@/core/delegation/bits.ts";
import { retryWithin } from "@/core/delegation/retry.ts";
import type { StartTermsView } from "@/core/delegation/start-terms.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import { renamed } from "@/core/scm/github.ts";
import { reserveStart } from "@/worker/reserve.ts";
import type { StartGrantDeps, StartGrantRequest, StartResult } from "@/worker/start-grant.ts";
import { Said } from "@/core/scm/transient.ts";

/** NOT_YOURS is the refusal when someone other than the delegator starts on an open delegation. */
const NOT_YOURS = "the work item's open delegation belongs to someone else; ask them";

/** CHANGED is the refusal when the current definition differs from the delegation's pin. */
const CHANGED = "the definition changed since grant; start with new terms";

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
  if (open.delegator !== profile) throw new Said(NOT_YOURS);
  const { effective } = open;
  // Counted by delegation, not by work item: its runs may be stored under an earlier name (#250).
  const { writeRuns, remainingCents } = deps.sessions.spendFor(open.id, effective.budgetCeilingCents.value);
  const continues = { delegation: open.id, writeRuns, max: effective.maxWriteRuns.value };
  const payerLabel = effective.payer.value.payer === "org" ? "the org pays" : "you pay";
  const labels = { bits: labelOf(effective.bits.value), payer: payerLabel };
  const view: StartTermsView = { terms: effective, termsHash: open.termsHash, labels, continues };
  const asWas = open.granted.workItem;
  const moved = renamed(asWas, run.task);
  // Only a fresh read proves the earlier name is this repository; without it nothing new is offered (#250).
  if (moved && request.repo === undefined) {
    const why = `the open delegation ${open.id} was granted as ${asWas}, which may be an earlier name of this repository`;
    return { kind: "refused", reason: `${why}; end that delegation, then start again` };
  }
  if (asWas !== run.task) {
    const why = moved ? "an earlier name of this repository" : "spelled differently";
    const reason = `the open delegation was granted as ${asWas}, ${why}; start with new terms. What it spent does not carry over`;
    return { kind: "changed", changed: ["repository"], reason, ...view };
  }
  if (open.status === "parked")
    return { kind: "changed", changed: ["status"], reason: "needs a superseding delegation", ...view };
  // A preview during a live run says so, instead of blaming the budget its reserved cap uses up.
  const live = deps.sessions.liveOn(run.task, open.id, request.repo);
  if (live && request.preview) throw new Said(`${run.task} already has a run (${live.state})`);
  const check = retryWithin(effective, { ...run, remainingCents, host: run.adapter === HOST_ADAPTER });
  if (!check.ok) return { kind: "changed", changed: [check.term], reason: check.reason, ...view };
  // Only a writer's Start is checked: the cron's reviewers and fixers reserve elsewhere, with no board config in
  // that path and a shipped review policy, so v1 does not re-check them (ARCHITECTURE section 11). The check runs
  // before the preview returns, so the card shows the refusal before the click.
  const pinned = open.granted.definitionHash;
  const stamp = request.definition;
  if (pinned && !stamp) console.warn(`start on ${open.id} sent no definition stamp; the pin is not checked`);
  else if (pinned && stamp && pinned !== stamp.definitionHash)
    return { kind: "changed", changed: ["definition"], reason: CHANGED, ...view };
  if (request.preview) return { kind: "terms", ...view };
  if (request.termsHash !== undefined && request.termsHash !== open.termsHash)
    return { kind: "changed", changed: ["terms"], ...view };
  return reserveStart(deps.sessions, { ...run, delegation: open.id, profile }, deps.delegations, request.repo);
}
