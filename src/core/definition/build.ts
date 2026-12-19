import type { OrgPolicy } from "@/backend/payer.ts";
import type { ReviewPolicy } from "@/backend/review-policy/policy.ts";
import { type DefinitionInput, type EnvelopeInput, SCHEMA } from "@/core/definition/types.ts";
import { SHIPPED_DEFAULTS } from "@/core/delegation/resolve.ts";
import { sha256Hex } from "@/core/log/hash.ts";

/** MAX_ENTRY is the longest a source entry may be; `stampOf` also caps the joined list. */
const MAX_ENTRY = 200;

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();

/**
 * definitionOf copies the definition fields, and only those, from a review policy and the config's `models.default`.
 * Extra keys on either argument are never read.
 */
export function definitionOf(args: { modelsDefault: string; review: ReviewPolicy }): DefinitionInput {
  const { modelsDefault, review } = args;
  return {
    schema: SCHEMA,
    modelsDefault,
    mechanism: review.mechanism,
    maxRounds: review.maxRounds,
    autoMerge: review.autoMerge,
    deploys: review.deploys,
    publishes: review.publishes,
    pairing: Object.entries(review.pairing).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    alwaysHuman: sortedUnique(review.alwaysHuman),
  };
}

/**
 * envelopeOf copies the envelope fields: the configured allowlist, the org's payer policy, and the shipped limits.
 * `maxBudgetCents` is the shipped ceiling, never a request's cap.
 */
export function envelopeOf(args: { modelsAllow: readonly string[]; payer: OrgPolicy }): EnvelopeInput {
  const { modelsAllow, payer } = args;
  const bits = SHIPPED_DEFAULTS.ceilingBits;
  return {
    schema: SCHEMA,
    modelsAllow: sortedUnique(modelsAllow),
    ceilingBits: {
      edit: bits.edit,
      shell: bits.shell,
      network: bits.network,
      externalWrite: bits.externalWrite,
      merge: bits.merge,
    },
    maxBudgetCents: SHIPPED_DEFAULTS.budgetCeilingCents,
    maxExpiryMs: SHIPPED_DEFAULTS.expiryMs,
    maxWriteRuns: SHIPPED_DEFAULTS.maxWriteRuns,
    payerOffers: sortedUnique(payer.offers) as EnvelopeInput["payerOffers"],
    payerDefault: payer.default,
  };
}

/**
 * sourceOf returns `"<path>:<sha256 hex of the raw bytes>"`. Path separators are written as `/`. A path holding `:`,
 * or one that would make an entry longer than 200 characters, throws.
 */
export function sourceOf(path: string, bytes: Uint8Array): string {
  const clean = path.replaceAll("\\", "/");
  if (clean.includes(":")) throw new Error("a source path cannot hold ':'");
  const entry = `${clean}:${sha256Hex(bytes)}`;
  if (entry.length > MAX_ENTRY) throw new Error("a source path is too long");
  return entry;
}
