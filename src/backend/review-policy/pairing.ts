import { DEFAULT_PAIRING } from "@/backend/review-policy/defaults.ts";
import type { ReviewPolicy } from "@/backend/review-policy/policy.ts";

/**
 * Who reviews whom (#140). A pairing maps a writer's model family to the model that reviews it, and never pairs a
 * family, or a vendor outside Claude, with itself.
 */

/** FAMILIES lists the model families a pairing may never review with themselves. */
const FAMILIES: readonly string[] = ["opus", "sonnet", "fable", "haiku", "mythos"];

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** vendor is a model ID's leading word, such as `gpt` or `gemini`; Claude's families are told apart by FAMILIES. */
const vendor = (id: string): string | undefined => /^[a-z]+/.exec(id)?.[0];

/** sameFamily is true when one model would review its own family's work, or its own vendor's outside Claude. */
export function sameFamily(writer: string, reviewer: string): boolean {
  const [w, r] = [writer.trim().toLowerCase(), reviewer.trim().toLowerCase()];
  if (r.includes(w) || w.includes(r)) return true;
  if (FAMILIES.some((family) => w.includes(family) && r.includes(family))) return true;
  const writerVendor = vendor(w);
  return writerVendor !== "claude" && writerVendor === vendor(r);
}

/**
 * parsePairing checks a pairing a person sent. Missing means the default; families are trimmed and lowercased, and two
 * that differ only in case, an empty name, or a family paired with itself rejects the whole pairing.
 */
export function parsePairing(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return { ...DEFAULT_PAIRING };
  if (!isObject(value) || Object.keys(value).length === 0) return undefined;
  const pairs = Object.entries(value).map(([family, model]) => [family.trim().toLowerCase(), model] as const);
  if (new Set(pairs.map(([family]) => family)).size !== pairs.length) return undefined;
  const valid = pairs.every(([family, model]) => isText(family) && isText(model) && !sameFamily(family, model));
  return valid ? Object.fromEntries(pairs.map(([family, model]) => [family, String(model).trim()])) : undefined;
}

/**
 * reviewerFor picks the model that reviews a writer's work, matching the pairing's families as substrings of the
 * writer's model ID, longest family first. It returns undefined when no family matches or the reviewer would be the
 * writer's own family, so the caller asks a person.
 */
export function reviewerFor(writerModel: string, policy: Pick<ReviewPolicy, "pairing">): string | undefined {
  const model = writerModel.toLowerCase();
  const families = Object.keys(policy.pairing).sort((a, b) => b.length - a.length);
  const family = families.find((name) => model.includes(name));
  const reviewer = family ? policy.pairing[family] : undefined;
  if (!family || !reviewer || sameFamily(family, reviewer) || sameFamily(writerModel, reviewer)) return undefined;
  return reviewer;
}
