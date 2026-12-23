import type { OrgPolicy } from "@/backend/payer.ts";
import type { ReviewPolicy } from "@/core/definition/policy.ts";
import {
  type DefinitionInput,
  type EnvelopeInput,
  type FactoryInput,
  type FactoryStamp,
  SCHEMA,
  SPAWN_CHARS,
} from "@/core/definition/types.ts";
import { SHIPPED_DEFAULTS } from "@/core/delegation/resolve.ts";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { ParsedFactory } from "@/factory/types.ts";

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

/** FACTORY_SCHEMA is the version of the factory part of the definition input. */
const FACTORY_SCHEMA = 1;

/**
 * factoryOf copies the resolved factory into the definition input: spec version, name, repositories and each role's
 * effective model and prompt hash, sorted. Call it only when a factory exists; with none the input has no key.
 */
export function factoryOf(parsed: ParsedFactory): FactoryInput {
  return {
    schema: FACTORY_SCHEMA,
    specVersion: parsed.specVersion,
    name: parsed.name,
    repositories: sortedUnique(parsed.repositories),
    roles: [...parsed.roles]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((r) => ({
        name: r.name,
        kind: r.kind,
        model: r.model,
        promptHash: r.promptHash,
        spawnableBy: r.spawnableBy ? [...r.spawnableBy].sort() : null,
      })),
  };
}

/** factoryStampOf is what a delegation and run record about the factory, beside the hashed input. */
export function factoryStampOf(parsed: ParsedFactory): FactoryStamp {
  const { name, specVersion, coordinator } = parsed;
  const spawnableBy = parsed.roles.flatMap((r) =>
    r.spawnableBy ? [{ worker: r.name, names: [...r.spawnableBy] }] : [],
  );
  return {
    name,
    specVersion,
    ignored: [...parsed.ignored],
    ...(coordinator && { foreman: coordinator }),
    ...(spawnableBy.length > 0 &&
      (JSON.stringify(spawnableBy).length > SPAWN_CHARS
        ? { spawnableByOmitted: spawnableBy.length }
        : { spawnableBy })),
  };
}

/**
 * factorySourceOf returns `factory:<sha256 of the canonical sorted [[path, sha256 of raw bytes], ...]>`, 72
 * characters. It names a file set, not one file: `factory.yaml` and every `workers/<name>/worker.md` read.
 */
export function factorySourceOf(files: readonly (readonly [string, string])[]): string {
  const sorted = files.map(([path, hash]) => [path, hash]).sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
  return `factory:${sha256Hex(canonicalize(sorted as Canonical))}`;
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
