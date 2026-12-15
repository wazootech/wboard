import { DEFAULT_ALWAYS_HUMAN, DEFAULT_PAIRING } from "@/backend/review-policy/defaults.ts";
import { normaliseGlob } from "@/backend/review-policy/glob.ts";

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

const KEYS: readonly string[] = Object.keys(DEFAULT_REVIEW_POLICY);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const or = (value: unknown, fallback: unknown): unknown => (value === undefined ? fallback : value);

/** FAMILIES lists the model families a pairing may never review with themselves. */
const FAMILIES: readonly string[] = ["opus", "sonnet", "fable", "haiku", "mythos"];

function sameFamily(writer: string, reviewer: string): boolean {
  const [w, r] = [writer.toLowerCase(), reviewer.toLowerCase()];
  return r.includes(w) || w.includes(r) || FAMILIES.some((family) => w.includes(family) && r.includes(family));
}

function parsePairing(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return { ...DEFAULT_PAIRING };
  if (!isObject(value) || Object.keys(value).length === 0) return undefined;
  const pairs = Object.entries(value).map(([family, model]) => [family.trim().toLowerCase(), model] as const);
  const valid = pairs.every(([family, model]) => isText(family) && isText(model) && !sameFamily(family, model));
  return valid ? Object.fromEntries(pairs.map(([family, model]) => [family, String(model).trim()])) : undefined;
}

function parseGlobs(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every(isText)) return undefined;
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
  const mechanism = or(body.mechanism, base.mechanism) as ReviewMechanism;
  const maxRounds = or(body.maxRounds, base.maxRounds) as number;
  const [autoMerge, deploys, publishes] = (["autoMerge", "deploys", "publishes"] as const).map((key) =>
    or(body[key], base[key]),
  );
  const pairing = parsePairing(body.pairing);
  const alwaysHuman = parseGlobs(or(body.alwaysHuman, []));
  if (!MECHANISMS.includes(mechanism) || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS)
    return undefined;
  if (![autoMerge, deploys, publishes].every((flag) => typeof flag === "boolean")) return undefined;
  if (!pairing || !alwaysHuman) return undefined;
  const flags = { autoMerge: autoMerge as boolean, deploys: deploys as boolean, publishes: publishes as boolean };
  return { mechanism, pairing, maxRounds, ...flags, alwaysHuman };
}

/**
 * reviewerFor picks the model that reviews a writer's work, matching the pairing's families as substrings of the
 * writer's model ID, longest family first. It returns undefined when no family matches or the reviewer would be the
 * writer's own family, so the caller asks a person.
 */
export function reviewerFor(writerModel: string, policy: ReviewPolicy): string | undefined {
  const model = writerModel.toLowerCase();
  const families = Object.keys(policy.pairing).sort((a, b) => b.length - a.length);
  const family = families.find((name) => model.includes(name));
  const reviewer = family ? policy.pairing[family] : undefined;
  if (!family || !reviewer || sameFamily(family, reviewer) || sameFamily(writerModel, reviewer)) return undefined;
  return reviewer;
}
