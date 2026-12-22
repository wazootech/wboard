import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { StartGrantRequest } from "@/worker/start-grant.ts";

/** MAX_TEXT is the longest one source entry, and the joined list, may be. */
const MAX_TEXT = 200;

const HASH = /^[0-9a-f]{64}$/;

/** DELEGATION_ID is a delegation ID as wboard mints it: `dlg_` and a UUID. It goes into the intent key, so its length is bounded. */
const DELEGATION_ID = /^dlg_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** checked says why a Start request is malformed, or undefined when it is sound. */
export function checked(request: StartGrantRequest): string | undefined {
  const { run, models } = request;
  if (typeof run?.task !== "string" || !/^[^/\s]+\/[^#\s]+#\d+$/.test(run.task))
    return "name a work item as owner/repo#123";
  if (typeof run.userId !== "number" || typeof run.pilot !== "string") return "a run names its pilot";
  if (run.payer !== "org" && run.payer !== "personal") return "pick who pays";
  if (!Array.isArray(models) || !models.includes(run.model)) return `${run.model} is not allowed`;
  if (request.termsHash !== undefined && typeof request.termsHash !== "string") return "termsHash is a string";
  const { supersedes } = request;
  if (supersedes !== undefined && (typeof supersedes !== "string" || !DELEGATION_ID.test(supersedes)))
    return "supersedes is a delegation ID";
  return checkStamp(request.definition);
}

/** checkStamp says why a sent definition stamp is malformed, or undefined when it is absent or sound. */
export function checkStamp(stamp: DefinitionStamp | undefined): string | undefined {
  if (stamp === undefined) return undefined;
  if (typeof stamp !== "object" || stamp === null || Array.isArray(stamp)) return "a definition stamp is an object";
  const { definitionHash, envelopeHash, sourceHashes } = stamp;
  if (!HASH.test(String(definitionHash)) || !HASH.test(String(envelopeHash))) {
    return "a definition stamp holds 64-character hex hashes";
  }
  const sources: unknown = sourceHashes;
  if (
    !Array.isArray(sources) ||
    sources.length > 2 ||
    sources.some((s) => typeof s !== "string" || s.length > MAX_TEXT)
  )
    return "a definition stamp holds at most two sources of at most 200 characters";
  if (sources.join(",").length > MAX_TEXT) return "the stamp's sources are over 200 characters";
  return checkFactory(stamp.factory);
}

/** checkFactory says why a sent factory stamp is malformed, or undefined when it is absent or sound. */
function checkFactory(factory: unknown): string | undefined {
  if (factory === undefined) return undefined;
  if (typeof factory !== "object" || factory === null || Array.isArray(factory)) return "a factory stamp is an object";
  if (Object.keys(factory).some((k) => k !== "name" && k !== "specVersion" && k !== "ignored"))
    return "a factory stamp holds only a name, a spec version and ignored names";
  const { name, specVersion, ignored } = factory as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > 80 ||
    typeof specVersion !== "string" ||
    specVersion.length === 0 ||
    specVersion.length > 20
  )
    return "a factory stamp names the factory and its spec version";
  if (!Array.isArray(ignored) || ignored.length > 20 || ignored.some((s) => typeof s !== "string" || s.length > 80))
    return "a factory stamp lists at most 20 ignored names of at most 80 characters";
  return undefined;
}
