import { gate, type GateResult, type PullFacts } from "@/backend/review-policy/gate.ts";
import { HOST_ADVISORY } from "@/backend/review-policy/objection.ts";
import type { ReviewPolicy } from "@/core/definition/policy.ts";
import type { GateSettlement } from "@/core/seal/gate-input.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { human, sealProblem, type SealWaiver } from "@/core/verdict/gate-seal.ts";
import { type LiveState, type StaleReason, staleness } from "@/core/verdict/staleness.ts";
import { CHECKS_NAME } from "@/core/verdict/reviewer-status.ts";
import { statusOutcome } from "@/core/verdict/status-outcome.ts";
import { type ValidationContext, validateVerdict } from "@/core/verdict/validate.ts";

export type { SealWaiver };

/** VerdictFacts is a pull request's facts plus what the gate needs to judge a verdict against the live patch. */
export interface VerdictFacts extends PullFacts {
  /** The live patch identity; null matches nothing. */
  patchIdentity: string | null;
  /** The delegation's resolved definition hash; null while unstamped. */
  definitionHash: string | null;
  live: LiveState;
  context: ValidationContext;
  /**
   * The seal the settlement was read from. It binds by patch identity, so a rebase that keeps the identity keeps the
   * binding. The caller derives settlement.unsettled by identity too, not by endRef, or a rebase lists every scope.
   */
  seal?: { id: string; patchIdentity: string | null };
  waiver?: SealWaiver;
  now: number;
}

/** VerdictGateResult is gate()'s result plus what the gate record shows of the verdict. */
export interface VerdictGateResult extends GateResult {
  /** stale is why the record no longer holds, when that is why. */
  stale?: string;
  definition?: "matched" | "unstamped";
  sameFamily?: boolean | "unknown";
}

const STALE_TEXT: Record<StaleReason, string> = {
  coverage_stale: "the covered files changed since the review",
  base_touched: "the base branch changed a covered file since the review",
  base_unreadable: "the base branch changes could not be read",
  uncovered_path: "the pull request changes a path the review did not cover",
  no_identity: "the live patch has no identity",
};

/** outdated sends a record that no longer holds to a person, keeping why for the card. */
const outdated = (code: string, why: string, failureReason?: FailureReason): VerdictGateResult => ({
  ...human(`${code}: ${why}`, failureReason),
  stale: why,
});

const definitionOf = (verdict: VerdictRecord): "matched" | "unstamped" =>
  verdict.definitionHash === null ? "unstamped" : "matched";

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((p) => b.includes(p)) && b.every((p) => a.includes(p));

function definitionProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  if (verdict.definitionHash === facts.definitionHash) return undefined;
  return outdated("definition_stale", "the definition changed since the review", "definition_stale");
}

/** invalidVerdict is why the record itself may not be used. */
function invalidVerdict(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  // The definition is compared later against the delegation's, so validation reads it as the record's own.
  const invalid = validateVerdict(verdict, { ...facts.context, definitionHash: verdict.definitionHash });
  return invalid ? human(`invalid_verdict: ${invalid}`) : undefined;
}

/**
 * fixProblem is what stops a fixer: findings about another patch or definition. Evidence and coverage gate only a
 * merge, and at the reviewed head itself no patch identity is needed (#242).
 */
function fixProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  const same = verdict.patchIdentity !== null && verdict.patchIdentity === facts.patchIdentity;
  if (verdict.headSha !== facts.head && !same) return outdated("verdict_stale", "the patch changed since the review");
  return definitionProblem(verdict, facts);
}

/** verdictProblem runs a merge's own checks, in order; the first that fails goes to a person. */
function verdictProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  const id = verdict.patchIdentity;
  if (id === null || facts.patchIdentity === null)
    return outdated("verdict_stale", "the patch has no identity to compare");
  if (id !== facts.patchIdentity) {
    return outdated("verdict_stale", "the patch changed since the review");
  }
  const definition = definitionProblem(verdict, facts);
  if (definition) return definition;
  // The live state must describe the same patch the facts name, or its coverage was read from another one.
  // The definition check has passed, so every refusal from here on shows its state.
  const after = (r: VerdictGateResult | undefined) => (r ? { ...r, definition: definitionOf(verdict) } : r);
  const { live } = facts;
  if (live.identity !== facts.patchIdentity || !sameSet(live.paths, facts.paths)) {
    return after(outdated("verdict_stale", "the live state was read from a different patch"));
  }
  const stale = staleness(verdict, live);
  if (stale.stale) return after(outdated(stale.reason, STALE_TEXT[stale.reason]));
  return after(sealProblem(verdict, facts));
}

/** checksProblem stops a merge unless every check the verdict names holds: a `pass` alone does not say they did (#326). */
function checksProblem(verdict: VerdictRecord): VerdictGateResult | undefined {
  const { checks } = verdict;
  const open = checks.find((c) => c.status !== "holds");
  if (checks.length > 0 && !open) return undefined;
  if (checks.some((c) => c.status === "broken")) return human("checks_failed: a check the verdict relies on failed");
  if (!open || checks.some((c) => c.name === CHECKS_NAME && c.status !== "holds"))
    return human("checks_unavailable: the required checks were not read as passing", "checks_unavailable");
  // Waiting for CI cannot clear this one, as for an issue the reviewer saw only part of.
  return human(`not_checked: the reviewer did not check ${open.name}`);
}

/** settledFacts are the facts once sealProblem has passed: gate() reads every scope as settled. */
const settledFacts = (facts: VerdictFacts) => {
  const settlement: GateSettlement = { state: "evidence_settled", unsettled: [], bound: true };
  return { ...facts, settlement };
};

const mergeProblem = (verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined =>
  invalidVerdict(verdict, facts) ?? verdictProblem(verdict, facts) ?? checksProblem(verdict);

/** unopposed is true when only its placement keeps a pass from merging (#439). Anything unread is an objection. */
function unopposed(verdict: VerdictRecord, facts: VerdictFacts, policy: ReviewPolicy): boolean {
  try {
    if (mergeProblem(verdict, facts)) return false;
    const result = gate("merge", settledFacts(facts), policy);
    return result.outcome === "merge" || result.noObjection === true;
  } catch {
    return false;
  }
}

/**
 * gateVerdict decides what happens to a pull request from a verdict record. It checks what is specific to the verdict,
 * maps its status to today's outcomes and calls gate(), which keeps every other rule. Green CI alone never merges.
 * It is the one waiver path for a review judged from a record: sealProblem decides what a waiver covers, and gate()
 * then reads the evidence as settled. gate() reads a waiver itself only for a review from before records (#326).
 */
export function gateVerdict(verdict: VerdictRecord, facts: VerdictFacts, policy: ReviewPolicy): VerdictGateResult {
  try {
    const outcome = statusOutcome(verdict);
    const sameFamily = verdict.sameFamily;
    if (verdict.verifier?.placement === "local" && outcome.verdict === "merge") {
      return { ...human(HOST_ADVISORY), sameFamily, noObjection: unopposed(verdict, facts, policy) };
    }
    const problem =
      outcome.verdict === "merge"
        ? mergeProblem(verdict, facts)
        : (invalidVerdict(verdict, facts) ?? (outcome.verdict === "iterate" ? fixProblem(verdict, facts) : undefined));
    if (problem) return { ...problem, sameFamily };
    // Only a waiver that covers every unsettled scope reaches here with scopes unsettled; gate() reads them settled.
    const result = gate(outcome.verdict, settledFacts(facts), policy);
    const notes = outcome.withNotes && result.outcome === "merge" ? { reason: `${result.reason}, with notes` } : {};
    return {
      ...result,
      ...notes,
      definition: definitionOf(verdict),
      sameFamily,
    };
  } catch {
    return human("the gate could not read the verdict");
  }
}
