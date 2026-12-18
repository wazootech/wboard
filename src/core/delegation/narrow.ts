import type { DelegationTerms, Narrowing } from "@/core/delegation/types.ts";

type NumericTerm = "budgetCeilingCents" | "expiresAt" | "maxWriteRuns";

function narrowNumber(terms: DelegationTerms, term: NumericTerm, to: unknown): DelegationTerms {
  if (typeof to !== "number" || !Number.isSafeInteger(to) || to < 0)
    throw new Error(`${term} must be a non-negative integer`);
  if (to > terms[term].value) throw new Error(`${term} cannot widen`);
  return { ...terms, [term]: { ...terms[term], value: to } };
}

function narrowBits(terms: DelegationTerms, to: DelegationTerms["bits"]["value"]): DelegationTerms {
  for (const key of Object.keys(terms.bits.value) as (keyof typeof to)[])
    if (to[key] && !terms.bits.value[key]) throw new Error(`bits.${key} cannot widen`);
  return { ...terms, bits: { ...terms.bits, value: { ...to } } };
}

function narrowModel(terms: DelegationTerms, to: DelegationTerms["model"]["value"]): DelegationTerms {
  if (!to.allow.every((name) => terms.model.value.allow.includes(name))) throw new Error("model cannot widen");
  if (!to.allow.includes(to.chosen)) throw new Error("model chosen is outside its allowlist");
  return { ...terms, model: { ...terms.model, value: { allow: [...to.allow], chosen: to.chosen } } };
}

/**
 * narrowed applies one narrowing to effective terms and returns the new terms. It throws, naming the term, when the
 * value would widen what is effective: a higher budget, a later expiry, a higher maximum, a bit turned on, or a model
 * outside the allowlist. Widening needs a superseding delegation instead.
 */
export function narrowed(terms: DelegationTerms, change: Pick<Narrowing, "term" | "to">): DelegationTerms {
  const { term, to } = change;
  if (term === "bits") return narrowBits(terms, to as DelegationTerms["bits"]["value"]);
  if (term === "model") return narrowModel(terms, to as DelegationTerms["model"]["value"]);
  if (term === "budgetCeilingCents" || term === "expiresAt" || term === "maxWriteRuns")
    return narrowNumber(terms, term, to);
  throw new Error(`${String(term)} cannot be narrowed`);
}
