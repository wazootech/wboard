import { ceilingAllows, labelOf, PRESETS } from "@/core/delegation/bits.ts";
import type { Layer, ModelTerm, PermissionBits, Resolved } from "@/core/delegation/types.ts";

/** SHIPPED_DEFAULTS are the finite defaults every term falls back to. */
export const SHIPPED_DEFAULTS = {
  budgetCeilingCents: 500,
  expiryMs: 24 * 60 * 60 * 1000,
  maxWriteRuns: 3,
  bits: PRESETS.supervised,
} as const;

/** TermRequest is the terms one layer asks for; absent fields fall through to the next layer. */
export interface TermRequest {
  budgetCeilingCents?: number;
  /** expiresAt is epoch ms. */
  expiresAt?: number;
  maxWriteRuns?: number;
  bits?: PermissionBits;
  model?: ModelTerm;
}

/** Envelope is what org policy offers; a request outside it is refused, never clamped. */
export interface Envelope {
  ceilingBits: PermissionBits;
  maxBudgetCents: number;
  maxExpiryMs: number;
  maxWriteRuns: number;
  /** models is the org allowlist. */
  models: string[];
}

/** ResolvedTerms is the cascade result for the terms a request can set. */
export interface ResolvedTerms {
  budgetCeilingCents: Resolved<number>;
  expiresAt: Resolved<number>;
  maxWriteRuns: Resolved<number>;
  bits: Resolved<PermissionBits>;
  model: Resolved<ModelTerm>;
}

/** Refusal names the envelope term that refused a value. */
export interface Refusal {
  term: keyof ResolvedTerms;
  reason: string;
}

/** ResolveResult is the resolved terms, or the refusal. */
export type ResolveResult = { ok: true; terms: ResolvedTerms } | { ok: false; refusal: Refusal };

/** LayerInputs are the requests per layer; the shipped default sits under all of them. */
export interface LayerInputs {
  orgPolicy?: TermRequest;
  person?: TermRequest;
  oneRun?: TermRequest;
}

function pick<T>(get: (r: TermRequest) => T | undefined, inputs: LayerInputs, fallback: T): Resolved<T> {
  const order: [Layer, TermRequest | undefined][] = [
    ["one-run", inputs.oneRun],
    ["person", inputs.person],
    ["org-policy", inputs.orgPolicy],
  ];
  for (const [layer, req] of order) {
    const value = req ? get(req) : undefined;
    if (value !== undefined) return { value, layer };
  }
  return { value: fallback, layer: "shipped-default" };
}

/** checkEnvelope refuses the first term outside the envelope, naming it. */
export function checkEnvelope(t: ResolvedTerms, env: Envelope, now: number): Refusal | null {
  if (t.budgetCeilingCents.value > env.maxBudgetCents) {
    return { term: "budgetCeilingCents", reason: `org policy caps the budget at ${env.maxBudgetCents} cents` };
  }
  if (t.expiresAt.value - now > env.maxExpiryMs) {
    return { term: "expiresAt", reason: `org policy caps the expiry at ${env.maxExpiryMs} ms` };
  }
  if (t.maxWriteRuns.value > env.maxWriteRuns) {
    return { term: "maxWriteRuns", reason: `org policy caps write runs at ${env.maxWriteRuns}` };
  }
  if (!ceilingAllows(env.ceilingBits, t.bits.value)) {
    return { term: "bits", reason: `org policy ceiling does not offer ${labelOf(t.bits.value)}` };
  }
  const { allow, chosen } = t.model.value;
  if (!allow.every((m) => env.models.includes(m)) || !allow.includes(chosen)) {
    return { term: "model", reason: "org policy does not offer that model" };
  }
  return null;
}

/** resolveTerms cascades one-run over person over org policy over shipped defaults, then refuses out-of-envelope values. */
export function resolveTerms(inputs: LayerInputs, env: Envelope, now: number): ResolveResult {
  const d = SHIPPED_DEFAULTS;
  const terms: ResolvedTerms = {
    budgetCeilingCents: pick((r) => r.budgetCeilingCents, inputs, d.budgetCeilingCents),
    expiresAt: pick((r) => r.expiresAt, inputs, now + d.expiryMs),
    maxWriteRuns: pick((r) => r.maxWriteRuns, inputs, d.maxWriteRuns),
    bits: pick((r) => r.bits, inputs, d.bits),
    model: pick((r) => r.model, inputs, { allow: env.models, chosen: env.models[0] ?? "" }),
  };
  for (const key of ["budgetCeilingCents", "expiresAt", "maxWriteRuns"] as const) {
    if (!Number.isFinite(terms[key].value)) return { ok: false, refusal: { term: key, reason: "must be finite" } };
  }
  const refusal = checkEnvelope(terms, env, now);
  return refusal ? { ok: false, refusal } : { ok: true, terms };
}
