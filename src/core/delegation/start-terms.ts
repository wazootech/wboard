import type { DefinitionStamp } from "@/core/definition/types.ts";
import { labelOf } from "@/core/delegation/bits.ts";
import { type Refusal, resolveTerms, SHIPPED_DEFAULTS } from "@/core/delegation/resolve.ts";
import { termsHash } from "@/core/delegation/sign.ts";
import type { DelegationTerms, ProfileId } from "@/core/delegation/types.ts";
import type { WorkItemRef } from "@/core/scm/types.ts";
import type { Payer } from "@/core/spend.ts";

/** HOUR_MS is the grain of every time in Start's terms. */
const HOUR_MS = 3_600_000;

/** StartTermsInput is what a manual Start knows when it shows or grants its terms. */
export interface StartTermsInput {
  /** task is the work item, `owner/repo#n`. */
  task: string;
  model: string;
  /** models is the org allowlist the picked model must sit in. */
  models: string[];
  payer: Payer;
  /** payerReason is why this payer pays, shown beside the terms, and recorded as the approval when it is not the org. */
  payerReason?: string;
  /** budgetCents is the run cap Start reserves, which the budget ceiling must cover. */
  budgetCents: number;
  profile: ProfileId;
  now: number;
  /** item is the work item by reference (#250), when its repository is known. */
  item?: WorkItemRef;
  /** definition is the identity the grant is stamped with; without it the stamps are null. */
  definition?: DefinitionStamp;
}

/** StartTermsView is the terms a person sees before the click, their hash, and the computed labels. */
export interface StartTermsView {
  terms: DelegationTerms;
  /** termsHash is what Start echoes back; a click grants only terms that hash the same. */
  termsHash: string;
  /** labels are computed, never stored. */
  labels: { bits: string; payer: string };
  /** continues is set when the work item's open delegation takes this Start, so no new terms are granted. */
  continues?: { delegation: string; writeRuns: number; max: number };
  /** ends lists the delegations a Start with these terms closes, when it supersedes one. */
  ends?: { delegation: string; workItem: string }[];
}

/** StartTerms is the shown terms, or the envelope term that refused them. */
export type StartTermsResult = { ok: true; view: StartTermsView } | { ok: false; refusal: Refusal };

/**
 * stampOf rounds a time down to the hour. Terms carry stamps rather than the exact time, so the hash a person was shown
 * still matches a moment later when they click; it changes only when the hour does.
 */
export const stampOf = (now: number): number => Math.floor(now / HOUR_MS) * HOUR_MS;

/**
 * startTerms resolves the terms of a manual Start: the shipped defaults inside an envelope made of the org's model
 * allowlist, with the payer and its approval. A value outside the envelope is refused, naming the term, never clamped.
 */
export function startTerms(input: StartTermsInput): StartTermsResult {
  const { task, model, models, payer, profile } = input;
  const stamp = stampOf(input.now);
  const inputs = { oneRun: { expiresAt: stamp + SHIPPED_DEFAULTS.expiryMs, model: { allow: [model], chosen: model } } };
  const envelope = {
    ceilingBits: SHIPPED_DEFAULTS.ceilingBits,
    maxBudgetCents: Math.max(SHIPPED_DEFAULTS.budgetCeilingCents, input.budgetCents),
    maxExpiryMs: SHIPPED_DEFAULTS.expiryMs,
    maxWriteRuns: SHIPPED_DEFAULTS.maxWriteRuns,
    models,
  };
  const resolved = resolveTerms(inputs, envelope, input.now);
  if (!resolved.ok) return resolved;
  const { terms } = resolved;
  if (terms.budgetCeilingCents.value < input.budgetCents)
    return { ok: false, refusal: { term: "budgetCeilingCents", reason: "the ceiling is below the run's cap" } };
  const org = payer === "org";
  const reason = input.payerReason ?? "chose this payer at Start";
  const approval = { by: profile, at: stamp, reason };
  const granted: DelegationTerms = {
    workItem: task,
    repo: task.split("#")[0] ?? task,
    ...(input.item && { workItemRef: input.item }),
    payer: {
      value: { payer, owner: org ? "org" : profile, ...(org ? {} : { approval }) },
      layer: "one-run",
    },
    ...terms,
    definitionHash: input.definition?.definitionHash ?? null,
    sourceHashes: input.definition?.sourceHashes ?? null,
    envelopeHash: input.definition?.envelopeHash ?? null,
    ...(input.definition?.factory ? { factory: input.definition.factory } : {}),
    ...(input.definition?.noFactory ? { noFactory: true as const } : {}),
    fallbackPayers: [],
    secretNames: [],
    exitPredicate: null,
  };
  const labels = { bits: labelOf(granted.bits.value), payer: input.payerReason ?? (org ? "the org pays" : "you pay") };
  return { ok: true, view: { terms: granted, termsHash: termsHash(granted), labels } };
}
