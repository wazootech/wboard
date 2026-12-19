import { DEFAULT_ALWAYS_HUMAN, DEFAULT_PAIRING } from "@/backend/review-policy/defaults.ts";
import { normaliseGlob } from "@/backend/review-policy/glob.ts";
import { parsePairing } from "@/backend/review-policy/pairing.ts";

/**
 * How an org reviews the pull requests its cloud sessions open (#140): who reviews, how many rounds, and what may merge
 * without a person. Every permission is off by default, so an org that never saved a policy merges nothing by itself.
 */

/** ReviewMechanism is who gives the verdict: a wboard reviewer session, Claude Approvals, or the org's own webhook. */
export type ReviewMechanism = "wboard" | "claude-approvals" | "custom";

/** ReviewPolicy is an org's rules for reviewing and merging a cloud session's pull request. */
export interface ReviewPolicy {
  mechanism: ReviewMechanism;
  /** pairing maps a writer's model family, such as `opus`, to the model ID that reviews its work. */
  pairing: Readonly<Record<string, string>>;
  /** maxRounds is how many reviews a pull request gets before a person takes over. */
  maxRounds: number;
  /** autoMerge lets wboard merge a pull request the reviewer passed. */
  autoMerge: boolean;
  /** deploys lets wboard auto-merge a pull request whose merge deploys. */
  deploys: boolean;
  /** publishes lets wboard auto-merge a pull request that bumps a published version. */
  publishes: boolean;
  /** alwaysHuman lists path globs a person must review whatever the verdict: DEFAULT_ALWAYS_HUMAN plus the org's own. */
  alwaysHuman: readonly string[];
}

/** MECHANISMS lists every ReviewMechanism, in the order settings show them. */
export const MECHANISMS: readonly ReviewMechanism[] = ["wboard", "claude-approvals", "custom"];

/** MAX_ROUNDS caps maxRounds, so a policy cannot loop a writer and reviewer without end. */
export const MAX_ROUNDS = 5;

/** DEFAULT_REVIEW_POLICY is the policy of an org that never saved one: wboard reviews, two rounds, a person merges. */
export const DEFAULT_REVIEW_POLICY: Readonly<ReviewPolicy> = Object.freeze({
  mechanism: "wboard",
  pairing: DEFAULT_PAIRING,
  maxRounds: 2,
  autoMerge: false,
  deploys: false,
  publishes: false,
  alwaysHuman: DEFAULT_ALWAYS_HUMAN,
});

/** orgReviewPolicy is the review policy every org has today; the reviewer and the definition stamp both take it here. */
export const orgReviewPolicy = (): Readonly<ReviewPolicy> => DEFAULT_REVIEW_POLICY;

const KEYS: readonly string[] = Object.keys(DEFAULT_REVIEW_POLICY);
/** MAX_ORG_GLOBS caps how many globs an org may add. */
export const MAX_ORG_GLOBS = 100;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
/** own reads a key the body itself holds, so a key inherited from a prototype never counts. */
const own = (body: Record<string, unknown>, key: string, fallback: unknown): unknown => {
  const value = Object.hasOwn(body, key) ? body[key] : undefined;
  return value === undefined ? fallback : value;
};

function parseGlobs(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ORG_GLOBS || Object.keys(value).length !== value.length)
    return undefined;
  const globs = value.map(normaliseGlob);
  if (globs.some((glob) => glob === undefined)) return undefined;
  return [...new Set([...DEFAULT_ALWAYS_HUMAN, ...(globs as string[])])];
}

/**
 * parseReviewPolicy checks a policy sent by a person. A missing field takes its default; an unknown key or a field of
 * the wrong shape rejects the whole policy, so a typo never turns a permission on. Org globs add to the defaults.
 */
export function parseReviewPolicy(body: unknown): ReviewPolicy | undefined {
  if (!isObject(body) || Object.keys(body).some((key) => !KEYS.includes(key))) return undefined;
  const base = DEFAULT_REVIEW_POLICY;
  const mechanism = own(body, "mechanism", base.mechanism) as ReviewMechanism;
  const maxRounds = own(body, "maxRounds", base.maxRounds) as number;
  const [autoMerge, deploys, publishes] = (["autoMerge", "deploys", "publishes"] as const).map((key) =>
    own(body, key, base[key]),
  );
  const pairing = parsePairing(own(body, "pairing", undefined));
  const alwaysHuman = parseGlobs(own(body, "alwaysHuman", []));
  if (!MECHANISMS.includes(mechanism) || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS)
    return undefined;
  if (![autoMerge, deploys, publishes].every((flag) => typeof flag === "boolean")) return undefined;
  if (!pairing || !alwaysHuman) return undefined;
  const flags = { autoMerge: autoMerge as boolean, deploys: deploys as boolean, publishes: publishes as boolean };
  return { mechanism, pairing, maxRounds, ...flags, alwaysHuman };
}
