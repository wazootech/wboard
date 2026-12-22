import { hasCapability, lackReason } from "@/core/scm/capability.ts";
import type { Capability, ProviderProfile, WriteCapability } from "@/core/scm/capability.ts";
import type { Fact } from "@/core/scm/fact.ts";
import type { ChangeEvaluation } from "@/core/scm/view.ts";

/** GateNeed is something an automated gate checks before it acts. */
export type GateNeed = "checks" | "reviews" | "mergeability" | "merge";

/** GapCause says why a need is not met by facts alone. */
export type GapCause = "capability_lacking" | "fact_absent" | "fact_unknown" | "write_not_granted";

/** HumanDecision is a named question for a person, raised because a gate cannot go on alone. */
export interface HumanDecision {
  need: GateNeed;
  cause: GapCause;
  /** code is `human.<need>.<cause>`, stable, safe to record in the event log. */
  code: string;
  /** question is one plain sentence a person can answer. */
  question: string;
  /** reason is the provider's own words for the gap. */
  reason: string;
}

/** GapInput is everything gateGaps reads. */
export interface GapInput {
  profile: ProviderProfile;
  evaluation: Pick<ChangeEvaluation, "checks" | "review" | "mergeable">;
  needs: readonly GateNeed[];
  granted: readonly WriteCapability[];
}

const QUESTIONS: Record<GateNeed, string> = {
  checks: "Merge without passing checks, since this provider reports none?",
  reviews: "Merge without a review decision, since this provider reports none?",
  mergeability: "Merge without knowing the provider says it can merge?",
  merge: "Merge this change by hand, since wboard may not merge here?",
};

function decision(need: GateNeed, cause: GapCause, reason: string): HumanDecision {
  return { need, cause, code: `human.${need}.${cause}`, question: QUESTIONS[need], reason };
}

function factGap(need: GateNeed, fact: Fact<unknown>): HumanDecision | undefined {
  if (fact.state === "absent") return decision(need, "fact_absent", fact.reason);
  if (fact.state === "unknown") return decision(need, "fact_unknown", fact.reason);
  return undefined;
}

function needGap(input: GapInput, need: GateNeed): HumanDecision | undefined {
  const { profile, evaluation, granted } = input;
  if (need === "merge") {
    if (!hasCapability(profile, "merge")) return decision(need, "capability_lacking", lackReason(profile, "merge"));
    return granted.includes("merge") ? undefined : decision(need, "write_not_granted", "merge was not granted");
  }
  const capability: Capability = need;
  if (!hasCapability(profile, capability)) return decision(need, "capability_lacking", lackReason(profile, capability));
  const fact: Fact<unknown> =
    need === "checks" ? evaluation.checks : need === "reviews" ? evaluation.review : evaluation.mergeable;
  return factGap(need, fact);
}

/** gateGaps returns one HumanDecision per gap, in `needs` order. Empty means no gap, not that a merge is allowed. */
export function gateGaps(input: GapInput): HumanDecision[] {
  const out: HumanDecision[] = [];
  for (const need of input.needs) {
    const gap = needGap(input, need);
    if (gap) out.push(gap);
  }
  return out;
}
