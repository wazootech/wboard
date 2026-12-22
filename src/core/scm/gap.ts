import { hasCapability, lackReason } from "@/core/scm/capability.ts";
import type { Capability, ProviderProfile, WriteCapability } from "@/core/scm/capability.ts";
import type { Fact } from "@/core/scm/fact.ts";
import type { ChangeEvaluation } from "@/core/scm/view.ts";

/** GateNeed is something an automated gate checks before it acts. */
export type GateNeed = "checks" | "reviews" | "mergeability" | "merge";

/** GapCause says why a need is not met by facts alone. */
export type GapCause =
  "capability_lacking" | "fact_absent" | "fact_unknown" | "required_unknown" | "none_required" | "write_not_granted";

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
  /** evaluation holds the facts, and `required`, the target's count of required checks, when it was read. */
  evaluation: Pick<ChangeEvaluation, "checks" | "review" | "mergeable"> & { required?: Fact<number> };
  needs: readonly GateNeed[];
  granted: readonly WriteCapability[];
}

const NO_ANSWER = "Whether this change can be merged is unknown, so does it merge cleanly?";
const NO_REVIEW = "There is no review decision to read, so who has looked at this change?";

/** QUESTIONS asks, for each need and cause, what a person must look at or decide, without suggesting an answer. */
const QUESTIONS: Record<GateNeed, Partial<Record<GapCause, string>>> = {
  checks: {
    capability_lacking: "This provider has no checks, so what shows that this change works?",
    fact_absent: "Some or all checks were cancelled, or none ran, so what shows that this change works?",
    fact_unknown: "The checks could not be read, so did they pass on this head?",
    required_unknown: "The list of required checks could not be read, so did every needed check pass?",
    none_required: "The base branch requires no checks, so are the checks that ran enough?",
  },
  reviews: { capability_lacking: NO_REVIEW, fact_absent: NO_REVIEW, fact_unknown: NO_REVIEW },
  mergeability: {
    capability_lacking: "This provider cannot say whether it can merge, so does this change merge cleanly?",
    fact_absent: NO_ANSWER,
    fact_unknown: NO_ANSWER,
  },
  merge: {
    capability_lacking: "This provider gives wboard no way to merge, so what should happen to this change?",
    write_not_granted: "wboard was not granted merge here, so what should happen to this change?",
  },
};

function decision(need: GateNeed, cause: GapCause, reason: string): HumanDecision {
  return { need, cause, code: `human.${need}.${cause}`, question: QUESTIONS[need][cause]!, reason };
}

function factGap(need: GateNeed, fact: Fact<unknown>): HumanDecision | undefined {
  if (fact.state === "absent") return decision(need, "fact_absent", fact.reason);
  if (fact.state !== "unknown") return undefined;
  return decision(need, fact.part === "required_list" ? "required_unknown" : "fact_unknown", fact.reason);
}

/** requiredGap is the gap in the count of required checks, when it was read. */
function requiredGap(required: Fact<number> | undefined): HumanDecision | undefined {
  if (!required) return undefined;
  if (required.state === "unknown") return decision("checks", "required_unknown", required.reason);
  if (required.state === "present" && required.value > 0) return undefined;
  return decision("checks", "none_required", "no check is required");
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
  return factGap(need, fact) ?? (need === "checks" ? requiredGap(evaluation.required) : undefined);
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
