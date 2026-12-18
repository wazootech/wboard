import { isPermissionBits, isSubset } from "@/core/delegation/bits.ts";
import type { DelegationTerms, ModelTerm, NarrowableTerm, PermissionBits } from "@/core/delegation/types.ts";

/** NarrowCheck is accepted, or refused with the reason. */
export type NarrowCheck = { ok: true } | { ok: false; reason: string };

/** Narrowed is a narrowed value, copied so the caller's object is never stored. */
type Narrowed = { ok: true; value: number | PermissionBits | ModelTerm } | { ok: false; reason: string };

const WIDENING = { ok: false, reason: "widening needs a superseding delegation" } as const;

function refuse(term: string, why: string): { ok: false; reason: string } {
  return { ok: false, reason: `${term} ${why}` };
}

function isModelTerm(v: unknown): v is ModelTerm {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return Array.isArray(m.allow) && m.allow.every((a) => typeof a === "string") && typeof m.chosen === "string";
}

function narrowNumber(term: NarrowableTerm, from: number, to: unknown): Narrowed {
  if (typeof to !== "number" || !Number.isFinite(to)) return refuse(term, "must be a finite number");
  if (term !== "expiresAt" && (!Number.isInteger(to) || to < 0)) return refuse(term, "must be a non-negative integer");
  return to <= from ? { ok: true, value: to } : WIDENING;
}

function narrowModel(from: ModelTerm, to: unknown): Narrowed {
  if (!isModelTerm(to)) return refuse("model", "must be an allowlist and a chosen model");
  const subset = to.allow.every((m) => from.allow.includes(m)) && to.allow.includes(to.chosen);
  return subset ? { ok: true, value: { allow: [...to.allow], chosen: to.chosen } } : WIDENING;
}

function narrowValue(effective: DelegationTerms, term: NarrowableTerm, to: unknown): Narrowed {
  switch (term) {
    case "budgetCeilingCents":
    case "expiresAt":
    case "maxWriteRuns":
      return narrowNumber(term, effective[term].value, to);
    case "bits":
      if (!isPermissionBits(to)) return refuse("bits", "must be exactly the five boolean bits");
      return isSubset(to, effective.bits.value) ? { ok: true, value: { ...to } } : WIDENING;
    case "model":
      return narrowModel(effective.model.value, to);
  }
}

/** checkNarrowing accepts a new value only when it is well formed and no wider than the effective one. */
export function checkNarrowing(effective: DelegationTerms, term: NarrowableTerm, to: unknown): NarrowCheck {
  const n = narrowValue(effective, term, to);
  return n.ok ? { ok: true } : n;
}

/** applyNarrowing returns the effective terms with one narrowed term, or the refusal. The layer is kept. */
export function applyNarrowing(
  effective: DelegationTerms,
  term: NarrowableTerm,
  to: unknown,
): { ok: true; terms: DelegationTerms } | { ok: false; reason: string } {
  const n = narrowValue(effective, term, to);
  if (!n.ok) return n;
  return { ok: true, terms: { ...effective, [term]: { value: n.value, layer: effective[term].layer } } };
}
