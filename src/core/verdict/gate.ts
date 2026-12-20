import { gate, type GateResult, type PullFacts } from "@/backend/review-policy/gate.ts";
import type { ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { GateSettlement } from "@/core/seal/gate-input.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { type LiveState, staleness } from "@/core/verdict/staleness.ts";
import { statusOutcome } from "@/core/verdict/status-outcome.ts";
import { type ValidationContext, validateVerdict } from "@/core/verdict/validate.ts";

/** SealWaiver excuses unsettled scopes of one patch. It holds only with a reason, an approver and a future expiry. */
export interface SealWaiver {
  /** Repositories whose unsettled scopes it covers. */
  repositories: string[];
  /** The patch identity it was granted at. */
  patchIdentity: string;
  reason: string;
  approver: string;
  expiresAt: number;
}

/** VerdictFacts is a pull request's facts plus what the gate needs to judge a verdict against the live patch. */
export interface VerdictFacts extends PullFacts {
  /** The live patch identity; null matches nothing. */
  patchIdentity: string | null;
  /** The delegation's resolved definition hash; null while unstamped. */
  definitionHash: string | null;
  live: LiveState;
  context: ValidationContext;
  waiver?: SealWaiver;
  now: number;
}

/** VerdictGateResult is gate()'s result plus what the gate record shows of the verdict. */
export interface VerdictGateResult extends GateResult {
  failureReason?: FailureReason;
  definition?: "matched" | "unstamped";
  sameFamily?: boolean | "unknown";
}

const human = (reason: string, failureReason?: FailureReason): VerdictGateResult => ({
  outcome: "human",
  reason,
  ...(failureReason ? { failureReason } : {}),
});

function waived(facts: VerdictFacts, repos: string[]): boolean {
  const w = facts.waiver;
  if (!w || w.reason === "" || w.approver === "" || !(w.expiresAt > facts.now)) return false;
  if (w.patchIdentity !== facts.patchIdentity) return false;
  return repos.length > 0 && repos.every((repo) => w.repositories.includes(repo));
}

/** sealProblem says why the seal does not settle the verdict, or undefined; a covering waiver settles it. */
function sealProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  const unsettled = (reason: string) => human(`evidence_unsettled: ${reason}`, "evidence_unsettled");
  if (verdict.checkpointId === null) return unsettled("the verdict is provisional, with no checkpoint seal");
  const s = facts.settlement;
  if (s?.state === "evidence_settled" && s.unsettled.length === 0) return undefined;
  if (s && s.state !== "not_applicable" && waived(facts, s.unsettled)) return undefined;
  const repos = s && s.unsettled.length > 0 ? ` (${s.unsettled.join(", ")})` : "";
  return unsettled(`the seal is not settled${repos}`);
}

function definitionProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  if (verdict.definitionHash === facts.definitionHash) return undefined;
  return human("definition_stale: the definition changed since the review", "definition_stale");
}

/** verdictProblem runs the checks specific to a verdict, in order; the first that fails goes to a person. */
function verdictProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  // The definition is compared below against the delegation's, so validation reads it as the record's own.
  const invalid = validateVerdict(verdict, { ...facts.context, definitionHash: verdict.definitionHash });
  if (invalid) return human(`invalid_verdict: ${invalid}`);
  const id = verdict.patchIdentity;
  if (id === null || facts.patchIdentity === null || id !== facts.patchIdentity) {
    return human("verdict_stale: the patch changed since the review");
  }
  const definition = definitionProblem(verdict, facts);
  if (definition) return definition;
  const stale = staleness(verdict, facts.live);
  if (stale.stale) return human(`${stale.reason}: the covered files changed since the review`);
  return sealProblem(verdict, facts);
}

/**
 * gateVerdict decides what happens to a pull request from a verdict record. It checks what is specific to the verdict,
 * maps its status to today's outcomes and calls gate(), which keeps every other rule. Green CI alone never merges.
 */
export function gateVerdict(verdict: VerdictRecord, facts: VerdictFacts, policy: ReviewPolicy): VerdictGateResult {
  try {
    const outcome = statusOutcome(verdict);
    if (verdict.verifier?.placement === "local" && outcome.verdict === "merge") {
      return human("a host verdict is advisory; a person merges");
    }
    const problem = verdictProblem(verdict, facts);
    if (problem) return problem;
    // Only a waiver that covers every unsettled scope reaches here with scopes unsettled; gate() reads them settled.
    const settled: GateSettlement = { state: "evidence_settled", unsettled: [], bound: true };
    const result = gate(outcome.verdict, { ...facts, settlement: settled }, policy);
    const notes = outcome.withNotes && result.outcome === "merge" ? { reason: `${result.reason}, with notes` } : {};
    return {
      ...result,
      ...notes,
      definition: verdict.definitionHash === null ? "unstamped" : "matched",
      sameFamily: verdict.sameFamily,
    };
  } catch {
    return human("the gate could not read the verdict");
  }
}
