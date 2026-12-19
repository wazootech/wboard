import {
  type DefinitionInput,
  type DefinitionStamp,
  type EnvelopeInput,
  type FactoryStamp,
} from "@/core/definition/types.ts";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";

/** MAX_SOURCES is the longest the joined source list may be, in characters. */
const MAX_SOURCES = 200;

const DEFINITION_KEYS: ReadonlySet<string> = new Set([
  "schema",
  "modelsDefault",
  "mechanism",
  "maxRounds",
  "autoMerge",
  "deploys",
  "publishes",
  "pairing",
  "alwaysHuman",
  "factory",
]);
const ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "schema",
  "modelsAllow",
  "ceilingBits",
  "maxBudgetCents",
  "maxExpiryMs",
  "maxWriteRuns",
  "payerOffers",
  "payerDefault",
]);

/** canonicalInput is the canonical string of an input. A key outside the input's field list throws. */
export function canonicalInput(input: DefinitionInput | EnvelopeInput): string {
  const known = "mechanism" in input ? DEFINITION_KEYS : ENVELOPE_KEYS;
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new Error(`"${key}" is not a hashed field`);
  }
  return canonicalize(input as unknown as Canonical);
}

/**
 * stampOf hashes the definition and envelope inputs and lists the sorted, de-duplicated source entries. It throws on
 * a path listed twice with different hashes, and on a joined list longer than 200 characters.
 */
export function stampOf(
  inputs: { definition: DefinitionInput; envelope: EnvelopeInput; factory?: FactoryStamp },
  sources: readonly string[],
): DefinitionStamp {
  const sourceHashes = [...new Set(sources)].sort();
  const paths = new Set<string>();
  for (const entry of sourceHashes) {
    const path = entry.slice(0, entry.lastIndexOf(":"));
    if (paths.has(path)) throw new Error("a source path is listed with two different hashes");
    paths.add(path);
  }
  if (sourceHashes.join(",").length > MAX_SOURCES) throw new Error("the source list is too long");
  return {
    definitionHash: sha256Hex(canonicalInput(inputs.definition)),
    envelopeHash: sha256Hex(canonicalInput(inputs.envelope)),
    sourceHashes,
    ...(inputs.factory ? { factory: inputs.factory } : {}),
  };
}
