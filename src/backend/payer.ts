import type { Payer } from "@/core/spend.ts";

/**
 * Who pays for a Start (#93). The order is the person's choice for this one run, then their saved default, then the
 * org's default. A payer that cannot pay is never swapped for another silently: the answer asks first.
 */

/** OrgPolicy is which payers an org offers its members, and the one it prefers. */
export interface OrgPolicy {
  offers: Payer[];
  /** default is the payer used when a person has chosen none; null leaves it to the first one offered. */
  default: Payer | null;
}

/** PayerChoice is everything resolvePayer reads. */
export interface PayerChoice {
  /** once is the person's choice for this one run, which wins over every saved one. */
  once?: Payer;
  /** saved is the person's saved default, or null when they never chose. */
  saved: Payer | null;
  policy: OrgPolicy;
  /** usable lists the payers that can pay for this Start now: set up, and not the one that just failed. */
  usable: Payer[];
}

/** PayerSource says which step of the order picked the payer. */
export type PayerSource = "once" | "saved" | "org";

/** Confirmation is the question Start asks before another payer pays: who was wanted, who would pay, and why. */
export interface Confirmation {
  wanted: Payer;
  instead: Payer;
  reason: string;
}

/** Resolution is who pays for a Start, the question to ask first, or why nobody can. */
export type Resolution =
  | { kind: "pay"; payer: Payer; from: PayerSource }
  | ({ kind: "confirm" } & Confirmation)
  | { kind: "refuse"; reason: string };

/** PAYER_LABEL names each payer for people. */
export const PAYER_LABEL: Record<Payer, string> = { org: "the org's key", personal: "your own key" };

function wanted(choice: PayerChoice): { payer: Payer; from: PayerSource } | undefined {
  const { once, saved, policy } = choice;
  if (once) return { payer: once, from: "once" };
  // A saved default the org no longer offers is skipped, so the org's policy decides.
  if (saved && policy.offers.includes(saved)) return { payer: saved, from: "saved" };
  const fallback = policy.default && policy.offers.includes(policy.default) ? policy.default : policy.offers[0];
  return fallback ? { payer: fallback, from: "org" } : undefined;
}

/** resolvePayer picks who pays for a Start, or says what to confirm first. It never picks a payer nobody chose. */
export function resolvePayer(choice: PayerChoice, why?: string): Resolution {
  const { once, policy, usable } = choice;
  if (once && !policy.offers.includes(once))
    return { kind: "refuse", reason: `the org does not offer ${PAYER_LABEL[once]}` };
  const pick = wanted(choice);
  if (!pick) return { kind: "refuse", reason: "the org offers no way to pay" };
  if (usable.includes(pick.payer)) return { kind: "pay", ...pick };
  const reason = why ?? `${PAYER_LABEL[pick.payer]} cannot pay for cloud sessions yet`;
  const instead = policy.offers.find((payer) => payer !== pick.payer && usable.includes(payer));
  if (!instead) return { kind: "refuse", reason };
  return {
    kind: "confirm",
    wanted: pick.payer,
    instead,
    reason: `${reason}; ${PAYER_LABEL[instead]} would pay instead`,
  };
}
