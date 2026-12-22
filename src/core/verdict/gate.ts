import { gate, type GateResult, type PullFacts } from "@/backend/review-policy/gate.ts";
import type { ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { GateSettlement } from "@/core/seal/gate-input.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { type LiveState, type StaleReason, staleness } from "@/core/verdict/staleness.ts";
import { CHECKS_NAME } from "@/core/verdict/reviewer-status.ts";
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
  failureReason?: FailureReason;
  definition?: "matched" | "unstamped";
  sameFamily?: boolean | "unknown";
}

const human = (reason: string, failureReason?: FailureReason): VerdictGateResult => ({
  outcome: "human",
  reason,
  ...(failureReason ? { failureReason } : {}),
});

const STALE_TEXT: Record<StaleReason, string> = {
  coverage_stale: "the covered files changed since the review",
  base_touched: "the base branch changed a covered file since the review",
  base_unreadable: "the base branch changes could not be read",
  uncovered_path: "the pull request changes a path the review did not cover",
  no_identity: "the live patch has no identity",
};

const definitionOf = (verdict: VerdictRecord): "matched" | "unstamped" =>
  verdict.definitionHash === null ? "unstamped" : "matched";

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((p) => b.includes(p)) && b.every((p) => a.includes(p));

const filled = (s: unknown): boolean => typeof s === "string" && s !== "";

function waived(facts: VerdictFacts, repos: string[]): boolean {
  const w = facts.waiver;
  if (!w || !filled(w.reason) || !filled(w.approver) || !(w.expiresAt > facts.now)) return false;
  if (w.patchIdentity !== facts.patchIdentity) return false;
  return w.repositories.length > 0 && repos.every((repo) => w.repositories.includes(repo));
}

/**
 * unsealed is true for a run with no seal at all, which the merge gate also lets a waiver pass (#314). The caller
 * passes only a verified waiver whose sealId is null and whose run is this verdict's writer run, as waiverCovers
 * enforces on the merge gate.
 */
function unsealed(verdict: VerdictRecord, facts: VerdictFacts): boolean {
  return verdict.checkpointId === null && !facts.seal && facts.settlement?.state === "not_applicable";
}

/** sealProblem says why the seal does not settle the verdict, or undefined; a covering waiver settles it. */
function sealProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  const unsettled = (reason: string) => human(`evidence_unsettled: ${reason}`, "evidence_unsettled");
  if (unsealed(verdict, facts) && waived(facts, facts.settlement?.unsettled ?? [])) return undefined;
  if (verdict.checkpointId === null) return unsettled("the verdict is provisional, with no checkpoint seal");
  const { seal } = facts;
  const mine = seal?.id === verdict.checkpointId && seal.patchIdentity !== null;
  if (!seal || !mine || seal.patchIdentity !== verdict.patchIdentity) {
    return unsettled("the settlement is not this verdict's seal at this patch");
  }
  const s = facts.settlement;
  if (s?.state === "evidence_settled" && s.unsettled.length === 0) return undefined;
  // A sealed verdict's waiver must excuse a named scope; a not_applicable settlement beside a seal is inconsistent.
  if (s && s.state !== "not_applicable" && s.unsettled.length > 0 && waived(facts, s.unsettled)) return undefined;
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
  // The live state must describe the same patch the facts name, or its coverage was read from another one.
  // The definition check has passed, so every refusal from here on shows its state.
  const after = (r: VerdictGateResult | undefined) => (r ? { ...r, definition: definitionOf(verdict) } : r);
  const { live } = facts;
  if (live.identity !== facts.patchIdentity || !sameSet(live.paths, facts.paths)) {
    return after(human("verdict_stale: the live state was read from a different patch"));
  }
  const stale = staleness(verdict, live);
  if (stale.stale) return after(human(`${stale.reason}: ${STALE_TEXT[stale.reason]}`));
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

/**
 * gateVerdict decides what happens to a pull request from a verdict record. It checks what is specific to the verdict,
 * maps its status to today's outcomes and calls gate(), which keeps every other rule. Green CI alone never merges.
 */
export function gateVerdict(verdict: VerdictRecord, facts: VerdictFacts, policy: ReviewPolicy): VerdictGateResult {
  try {
    const outcome = statusOutcome(verdict);
    const sameFamily = verdict.sameFamily;
    if (verdict.verifier?.placement === "local" && outcome.verdict === "merge") {
      return { ...human("a host verdict is advisory; a person merges"), sameFamily };
    }
    const problem =
      verdictProblem(verdict, facts) ?? (outcome.verdict === "merge" ? checksProblem(verdict) : undefined);
    if (problem) return { ...problem, sameFamily };
    // Only a waiver that covers every unsettled scope reaches here with scopes unsettled; gate() reads them settled.
    const settled: GateSettlement = { state: "evidence_settled", unsettled: [], bound: true };
    const result = gate(outcome.verdict, { ...facts, settlement: settled }, policy);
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
