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
  pairing: Record<string, string>;
  /** maxRounds is how many reviews a pull request gets before a person takes over. */
  maxRounds: number;
  /** autoMerge lets wboard merge a pull request the reviewer passed. */
  autoMerge: boolean;
  /** deploys lets wboard auto-merge a pull request whose merge deploys. */
  deploys: boolean;
  /** publishes lets wboard auto-merge a pull request that bumps a published version. */
  publishes: boolean;
  /** alwaysHuman lists path globs that a person must review, whatever the verdict. */
  alwaysHuman: string[];
}

/** MECHANISMS lists every ReviewMechanism, in the order settings show them. */
export const MECHANISMS: readonly ReviewMechanism[] = ["wboard", "claude-approvals", "custom"];

/** MAX_ROUNDS caps maxRounds, so a policy cannot loop a writer and reviewer without end. */
export const MAX_ROUNDS = 5;

/** DEFAULT_PAIRING has a different family review each writer: Fable reviews the others, and Opus reviews Fable. */
export const DEFAULT_PAIRING: Record<string, string> = {
  opus: "claude-fable-5-2",
  sonnet: "claude-fable-5-2",
  fable: "claude-opus-5-5",
  haiku: "claude-fable-5-2",
};

/** DEFAULT_ALWAYS_HUMAN is the code a person reviews by default: CI, ownership, and auth, token, payer and vault code. */
export const DEFAULT_ALWAYS_HUMAN: readonly string[] = [
  ".github/workflows/**",
  ".github/CODEOWNERS",
  "src/**/*auth*.ts",
  "src/**/*token*.ts",
  "src/**/*secret*.ts",
  "src/**/*vault*.ts",
  "src/**/*payer*.ts",
  "src/backend/org-policy.ts",
  "src/hosted/paid-start.ts",
  "src/hosted/crypto.ts",
  "src/backend/review-*.ts",
];

/** DEFAULT_REVIEW_POLICY is the policy of an org that never saved one: wboard reviews, two rounds, a person merges. */
export const DEFAULT_REVIEW_POLICY: ReviewPolicy = {
  mechanism: "wboard",
  pairing: DEFAULT_PAIRING,
  maxRounds: 2,
  autoMerge: false,
  deploys: false,
  publishes: false,
  alwaysHuman: [...DEFAULT_ALWAYS_HUMAN],
};

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function parsePairing(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return DEFAULT_PAIRING;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.some(([family, model]) => !isText(family) || !isText(model))) return undefined;
  return Object.fromEntries(entries.map(([family, model]) => [family.trim().toLowerCase(), String(model).trim()]));
}

function flag(value: unknown, fallback: boolean): boolean | undefined {
  if (value === undefined) return fallback;
  return typeof value === "boolean" ? value : undefined;
}

/**
 * parseReviewPolicy checks a policy sent by a person. A missing field takes its default; a field of the wrong shape
 * rejects the whole policy, so a typo never turns a permission on.
 */
export function parseReviewPolicy(body: unknown): ReviewPolicy | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const doc = body as Partial<Record<keyof ReviewPolicy, unknown>>;
  const base = DEFAULT_REVIEW_POLICY;
  const mechanism = doc.mechanism ?? base.mechanism;
  if (!MECHANISMS.includes(mechanism as ReviewMechanism)) return undefined;
  const maxRounds = doc.maxRounds ?? base.maxRounds;
  if (!Number.isInteger(maxRounds) || (maxRounds as number) < 1 || (maxRounds as number) > MAX_ROUNDS) return undefined;
  const alwaysHuman = doc.alwaysHuman ?? base.alwaysHuman;
  if (!Array.isArray(alwaysHuman) || !alwaysHuman.every(isText)) return undefined;
  const pairing = parsePairing(doc.pairing);
  const autoMerge = flag(doc.autoMerge, base.autoMerge);
  const deploys = flag(doc.deploys, base.deploys);
  const publishes = flag(doc.publishes, base.publishes);
  if (!pairing || autoMerge === undefined || deploys === undefined || publishes === undefined) return undefined;
  const globs = alwaysHuman.map((glob: string) => glob.trim());
  return {
    mechanism: mechanism as ReviewMechanism,
    pairing,
    maxRounds: maxRounds as number,
    autoMerge,
    deploys,
    publishes,
    alwaysHuman: globs,
  };
}

/**
 * reviewerFor picks the model that reviews a writer's work, matching the pairing's families as substrings of the
 * writer's model ID, longest family first. It returns undefined when no family matches, so the caller asks a person.
 */
export function reviewerFor(writerModel: string, policy: ReviewPolicy): string | undefined {
  const model = writerModel.toLowerCase();
  const families = Object.keys(policy.pairing).sort((a, b) => b.length - a.length);
  const family = families.find((name) => model.includes(name));
  return family ? policy.pairing[family] : undefined;
}
