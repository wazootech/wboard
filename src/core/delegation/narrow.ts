import { isSubset } from "@/core/delegation/bits.ts";
import type { DelegationTerms, ModelTerm, PermissionBits } from "@/core/delegation/types.ts";

/** NarrowableTerm is a term that can narrow in place; every other term needs a superseding delegation. */
export type NarrowableTerm = "budgetCeilingCents" | "expiresAt" | "maxWriteRuns" | "bits" | "model";

/** NarrowCheck is accepted, or refused with the reason. */
export type NarrowCheck = { ok: true } | { ok: false; reason: string };

const WIDENING = { ok: false, reason: "widening needs a superseding delegation" } as const;

function smaller(from: number, to: number): NarrowCheck {
  return Number.isFinite(to) && to <= from ? { ok: true } : WIDENING;
}

function modelNarrower(from: ModelTerm, to: ModelTerm): NarrowCheck {
  const subset = to.allow.every((m) => from.allow.includes(m)) && to.allow.includes(to.chosen);
  return subset ? { ok: true } : WIDENING;
}

/** checkNarrowing accepts a new value only when it is no wider than the effective one. */
export function checkNarrowing(effective: DelegationTerms, term: NarrowableTerm, to: unknown): NarrowCheck {
  switch (term) {
    case "budgetCeilingCents":
    case "expiresAt":
    case "maxWriteRuns":
      return typeof to === "number" ? smaller(effective[term].value, to) : WIDENING;
    case "bits":
      return isSubset(to as PermissionBits, effective.bits.value) ? { ok: true } : WIDENING;
    case "model":
      return modelNarrower(effective.model.value, to as ModelTerm);
  }
}

/** applyNarrowing returns the effective terms with one narrowed term, or the refusal. The layer is kept. */
export function applyNarrowing(
  effective: DelegationTerms,
  term: NarrowableTerm,
  to: unknown,
): { ok: true; terms: DelegationTerms } | { ok: false; reason: string } {
  const check = checkNarrowing(effective, term, to);
  if (!check.ok) return check;
  return { ok: true, terms: { ...effective, [term]: { value: to, layer: effective[term].layer } } };
}
