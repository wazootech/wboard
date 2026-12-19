import { type DefinitionInput, type DefinitionStamp, type EnvelopeInput, SCHEMA } from "@/core/definition/types.ts";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";

/** canonicalInput is the canonical string of an input, with `schema` set to the current version. */
export function canonicalInput(input: DefinitionInput | EnvelopeInput): string {
  return canonicalize({ ...input, schema: SCHEMA } as unknown as Canonical);
}

/** stampOf hashes the definition and envelope inputs and lists the sorted, de-duplicated source entries. */
export function stampOf(
  inputs: { definition: DefinitionInput; envelope: EnvelopeInput },
  sources: readonly string[],
): DefinitionStamp {
  return {
    definitionHash: sha256Hex(canonicalInput(inputs.definition)),
    envelopeHash: sha256Hex(canonicalInput(inputs.envelope)),
    sourceHashes: [...new Set(sources)].sort(),
  };
}
