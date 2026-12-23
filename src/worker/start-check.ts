import { SPAWN_CHARS } from "@/core/definition/types.ts";
import { LIMITS, WORKER_NAME } from "@/factory/limits.ts";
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
  if (stamp.noFactory !== undefined && (stamp.noFactory !== true || stamp.factory !== undefined))
    return "a definition stamp says noFactory only as true, and with no factory";
  return checkFactory(stamp.factory);
}

const FACTORY_KEYS = ["name", "specVersion", "ignored", "foreman", "spawnableBy", "spawnableByOmitted"];

const isWorker = (value: unknown): boolean => typeof value === "string" && WORKER_NAME.test(value);

const isWorkers = (value: unknown): boolean =>
  Array.isArray(value) && value.length <= LIMITS.workers && value.every(isWorker);

const isDeclarations = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length <= LIMITS.workers &&
  JSON.stringify(value).length <= SPAWN_CHARS &&
  value.every((d: Record<string, unknown> | null) => isWorker(d?.worker) && isWorkers(d?.names));

const isOmitted = (count: unknown, kept: unknown): boolean =>
  kept === undefined && Number.isInteger(count) && (count as number) > 0 && (count as number) <= LIMITS.workers;

/** checkFactory says why a sent factory stamp is malformed, or undefined when it is absent or sound. */
function checkFactory(factory: unknown): string | undefined {
  if (factory === undefined) return undefined;
  if (typeof factory !== "object" || factory === null || Array.isArray(factory)) return "a factory stamp is an object";
  if (Object.keys(factory).some((k) => !FACTORY_KEYS.includes(k)))
    return "a factory stamp holds only its name, spec version, ignored names, foreman and spawnableBy";
  const { name, specVersion, ignored, foreman, spawnableBy, spawnableByOmitted } = factory as Record<string, unknown>;
  if (spawnableByOmitted !== undefined && !isOmitted(spawnableByOmitted, spawnableBy))
    return "a factory stamp counts omitted spawnableBy entries only when it holds none";
  if (foreman !== undefined && !isWorker(foreman)) return "a factory stamp's foreman is a worker name";
  if (spawnableBy !== undefined && !isDeclarations(spawnableBy))
    return "a factory stamp's spawnableBy lists workers and the workers each names";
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
