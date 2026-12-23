import type { ReviewMechanism } from "@/core/definition/policy.ts";
import type { PermissionBits } from "@/core/delegation/types.ts";
import type { Payer } from "@/core/spend.ts";

/**
 * Three hashes, each over its own fields, and no field is in two of them. Left out of every hash: the person, the
 * payer chosen, the model picked, the harness, the budget ceiling, the expiry, the bits granted, the maximum write
 * runs, secret names, timestamps, board sources, hosts and search queries, the paying key's model list,
 * `credentialRef`, vault entries and prompts.
 */

/** SCHEMA is the version of the hashed input shapes; changing a shape bumps it, and so changes every hash. */
export const SCHEMA = 1;

/** DefinitionInput is what the resolved-definition hash covers: what took effect. */
export interface DefinitionInput {
  /** schema is the input shape version (definition hash). */
  schema: number;
  /** modelsDefault is the config's `models.default` (definition hash). */
  modelsDefault: string;
  /** mechanism is who gives the review verdict (definition hash). */
  mechanism: ReviewMechanism;
  /** maxRounds is how many reviews a pull request gets (definition hash). */
  maxRounds: number;
  /** autoMerge lets wboard merge a passed pull request (definition hash). */
  autoMerge: boolean;
  /** deploys lets wboard auto-merge a deploying pull request (definition hash). */
  deploys: boolean;
  /** publishes lets wboard auto-merge a publishing pull request (definition hash). */
  publishes: boolean;
  /** pairing is `[family, reviewer model]` entries sorted by family (definition hash). */
  pairing: [string, string][];
  /** alwaysHuman is the path globs a person must review, sorted and de-duplicated (definition hash). */
  alwaysHuman: string[];
  /** factory is the repository factory's resolved roles; present only when a factory governs (definition hash). */
  factory?: FactoryInput;
}

/** FactoryRoleInput is one role as the definition hash sees it. */
export interface FactoryRoleInput {
  name: string;
  kind: string;
  /** model is the effective model after the cascade. */
  model: string;
  /** promptHash is the SHA-256 of the LF-normalised worker body. */
  promptHash: string;
  /** spawnableBy is the sorted declared names, or null when omitted. */
  spawnableBy: string[] | null;
}

/** FactoryInput is the factory part of the definition hash, present only when a factory exists. */
export interface FactoryInput {
  /** schema is the factory input shape version. */
  schema: number;
  specVersion: string;
  name: string;
  /** repositories is sorted. */
  repositories: string[];
  /** roles is sorted by name. */
  roles: FactoryRoleInput[];
}

/** FactoryStamp is what a delegation's terms and a run record about the factory; it is no hash input. */
export interface FactoryStamp {
  name: string;
  specVersion: string;
  /** ignored names the warned and ignored sections, at most 20, each at most 80 characters. */
  ignored: string[];
  /** foreman names the bare foreman, mapped to a coordinator preset that routes nothing. */
  foreman?: string;
  /** spawnableBy holds each worker's declaration as written. wboard records it and does not enforce it. */
  spawnableBy?: SpawnDeclaration[];
  /** spawnableByOmitted counts the declarations left out whole because they were over SPAWN_CHARS. */
  spawnableByOmitted?: number;
}

/** SPAWN_CHARS is the most characters of `spawnableBy` JSON a grant and its runs keep. */
export const SPAWN_CHARS = 4096;

/** SpawnDeclaration is one worker's `spawnableBy` list. */
export interface SpawnDeclaration {
  worker: string;
  names: string[];
}

/** EnvelopeInput is what the envelope hash covers: the org policy that bounded the grant. */
export interface EnvelopeInput {
  /** schema is the input shape version (envelope hash). */
  schema: number;
  /** modelsAllow is the configured allowlist, sorted; empty means every model the key can use (envelope hash). */
  modelsAllow: string[];
  /** ceilingBits is the most permission bits a grant may carry (envelope hash). */
  ceilingBits: PermissionBits;
  /** maxBudgetCents is the shipped budget ceiling, not a request's cap (envelope hash). */
  maxBudgetCents: number;
  /** maxExpiryMs is the longest a grant lasts (envelope hash). */
  maxExpiryMs: number;
  /** maxWriteRuns is the shipped write-run cap (envelope hash). */
  maxWriteRuns: number;
  /** payerOffers is the payers the org offers, sorted (envelope hash). Order is deliberately ignored,
   * though `resolvePayer` falls back to `offers[0]`; see #194. */
  payerOffers: Payer[];
  /** payerDefault is the org's preferred payer, or null (envelope hash). */
  payerDefault: Payer | null;
}

/** DefinitionStamp is the three identities a delegation's terms carry. */
export interface DefinitionStamp {
  /** definitionHash is the hash of what took effect. */
  definitionHash: string;
  /** envelopeHash is the hash of the org policy that bounded the grant. */
  envelopeHash: string;
  /** sourceHashes lists `"<path>:<sha256 of raw bytes>"` for each file a person approved. */
  sourceHashes: string[];
  /** factory is set only when a repository factory governed; absent otherwise. */
  factory?: FactoryStamp;
  /**
   * noFactory says the work item's repository was read and has no factory. That read is cached, so it can be up to 60
   * seconds old. With neither key, nothing was read.
   */
  noFactory?: true;
}
