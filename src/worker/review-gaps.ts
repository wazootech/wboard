import { unknownChecksOf } from "@/backend/review-policy/facts-from.ts";
import type { GateResult } from "@/backend/review-policy/gate.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { ProviderProfile } from "@/core/scm/capability.ts";
import { presentOf, unknownOf } from "@/core/scm/fact.ts";
import { type GapInput, type GateNeed, gateGaps, type HumanDecision } from "@/core/scm/gap.ts";
import type { Reading } from "@/worker/review-seals.ts";

/**
 * The gate's capability and fact gaps (#251). A gap can only take a merge away: it names the decision a person must
 * make, beside the gate's own reason. The provider's words for the gap are never kept.
 */

/** Asked is the decision a gap leaves to a person: its code and wboard's own question. */
export type Asked = Pick<HumanDecision, "code" | "question">;

/** NO_MERGE is why a passed merge goes to a person when only a gap stops it. */
export const NO_MERGE = "the reviewer passed it, but wboard cannot merge it on this provider";

const NEEDS: GateNeed[] = ["checks", "mergeability", "merge"];

const READABLE: GapInput["evaluation"] = {
  checks: presentOf("passed"),
  review: unknownOf("not needed"),
  mergeable: presentOf(true),
};

const asked = ({ code, question }: HumanDecision): Asked => ({ code, question });

/** ungrantedMerge is the question for a merge the provider refused because wboard may not make it. */
export function ungrantedMerge(profile: ProviderProfile): Asked {
  return asked(gateGaps({ profile, evaluation: READABLE, needs: ["merge"], granted: [] })[0]!);
}

/** stoppedBy is the needs a gap may speak for: all of them for a merge, else the rule that stopped it. */
function stoppedBy(decision: GateResult): GateNeed[] {
  if (decision.outcome === "merge") return NEEDS;
  if (decision.unmergeable) return ["mergeability"];
  return decision.failureReason === "checks_unavailable" ? ["checks"] : [];
}

/** firstGap is the gap that is why the gate stopped, or that stops a merge. A refused grant shows only when tried. */
function firstGap(profile: ProviderProfile, reading: Reading, decision: GateResult): HumanDecision | undefined {
  const input = { profile, granted: ["merge" as const] };
  if (!("error" in reading))
    return gateGaps({ ...input, evaluation: reading.facts.evaluation, needs: stoppedBy(decision) })[0];
  // Unknown checks leave no facts, so the gap is named from the error they threw.
  const checks = unknownChecksOf(reading.error);
  return checks && gateGaps({ ...input, evaluation: { ...READABLE, checks }, needs: ["checks"] })[0];
}

/**
 * withGaps adds the gap that is the gate's own reason for stopping a passed review, and turns a merge with one into a
 * person's. Beside a stronger reason it asks nothing, since a question there would invite the merge the gate refused.
 * A missing merge capability is no objection to the review (#439); missing evidence is one.
 */
export function withGaps(
  profile: ProviderProfile,
  verdict: Verdict,
  reading: Reading,
  stopped: GateResult,
): GateResult {
  const { unmergeable: _unstored, ...decision } = stopped;
  if (verdict !== "merge") return decision;
  try {
    const gap = firstGap(profile, reading, stopped);
    if (!gap) return decision;
    const ask = asked(gap);
    if (decision.outcome === "human") return { ...decision, ask };
    return { outcome: "human", reason: NO_MERGE, ask, noObjection: gap.need === "merge" };
  } catch {
    const reason = "wboard could not check what the provider can do";
    return decision.outcome === "merge" ? { outcome: "human", reason } : decision;
  }
}
