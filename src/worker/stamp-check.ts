import type { DefinitionStamp } from "@/core/definition/types.ts";

/** MAX_TEXT is the longest one source entry, and the joined list, may be. */
const MAX_TEXT = 200;

/** checkStamp says why a sent definition stamp is malformed, or undefined when it is absent or sound. */
export function checkStamp(stamp: DefinitionStamp | undefined): string | undefined {
  if (stamp === undefined) return undefined;
  const { definitionHash, envelopeHash, sourceHashes } = stamp;
  if (typeof definitionHash !== "string" || typeof envelopeHash !== "string") return "a definition stamp holds hashes";
  const sources: unknown = sourceHashes;
  if (
    !Array.isArray(sources) ||
    sources.length > 2 ||
    sources.some((s) => typeof s !== "string" || s.length > MAX_TEXT)
  )
    return "a definition stamp holds at most two sources of at most 200 characters";
  if (sources.join(",").length > MAX_TEXT) return "the stamp's sources are over 200 characters";
  return undefined;
}
