import type { FailureReason } from "@/core/log/enums.ts";
import type { VerdictFacts, VerdictGateResult } from "@/core/verdict/gate.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";

/** human sends a pull request to a person, with the gate record's failure reason when it has one. */
export const human = (reason: string, failureReason?: FailureReason): VerdictGateResult => ({
  outcome: "human",
  reason,
  ...(failureReason ? { failureReason } : {}),
});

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

const filled = (s: unknown): boolean => typeof s === "string" && s !== "";

function waived(facts: VerdictFacts, repos: string[]): boolean {
  const w = facts.waiver;
  if (!w || !filled(w.reason) || !filled(w.approver) || !(w.expiresAt > facts.now)) return false;
  if (w.patchIdentity !== facts.patchIdentity) return false;
  return w.repositories.length > 0 && repos.every((repo) => w.repositories.includes(repo));
}

/**
 * waivedUnbound is true for a provisional verdict a waiver settles (#314): the run has no seal at all, or its evidence
 * never bound to the reviewed head, as a failed capture leaves it, and the waiver names each unsettled repository. The
 * caller passes only a verified waiver that covers this run's latest seal, or no seal, at the live patch.
 */
function waivedUnbound(verdict: VerdictRecord, facts: VerdictFacts): boolean {
  const s = facts.settlement;
  if (verdict.checkpointId !== null || facts.seal || !s) return false;
  return (s.state === "not_applicable" || s.unsettled.length > 0) && waived(facts, s.unsettled);
}

/** sealProblem says why the seal does not settle the verdict, or undefined; a covering waiver settles it. */
export function sealProblem(verdict: VerdictRecord, facts: VerdictFacts): VerdictGateResult | undefined {
  const unsettled = (reason: string) => human(`evidence_unsettled: ${reason}`, "evidence_unsettled");
  if (waivedUnbound(verdict, facts)) return undefined;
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
