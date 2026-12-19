import type { DelegationTerms } from "@/core/delegation/types.ts";
import type { Payer } from "@/core/spend.ts";

/** RetryRequest is the part of a Start that a retry under an open delegation may choose. */
export interface RetryRequest {
  model: string;
  payer: Payer;
  /** budgetCents is the run cap the Start asks to reserve. */
  budgetCents: number;
  /** remainingCents is what the delegation's ceiling leaves after the runs already under it. */
  remainingCents: number;
  /** host is set for a run on the person's own machine, which their subscription pays: payer and budget do not apply. */
  host?: boolean;
}

/** RetryCheck is accepted, or refused naming the term the Start would widen. */
export type RetryCheck = { ok: true } | { ok: false; term: string; reason: string };

const WIDENING = "needs a superseding delegation";

/**
 * retryWithin compares a Start to the effective terms of the work item's open delegation. Only the model, the payer,
 * and the run cap are the request's choice; expiry, bits, and the maximum come from the delegation and are never
 * re-resolved. A Start that would widen any of them is refused.
 */
export function retryWithin(effective: DelegationTerms, request: RetryRequest): RetryCheck {
  if (!effective.model.value.allow.includes(request.model)) return { ok: false, term: "model", reason: WIDENING };
  if (request.host) return { ok: true };
  if (effective.payer.value.payer !== request.payer) return { ok: false, term: "payer", reason: WIDENING };
  if (request.budgetCents > request.remainingCents) return { ok: false, term: "budgetCents", reason: WIDENING };
  return { ok: true };
}
