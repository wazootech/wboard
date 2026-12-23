import { Said } from "@/core/scm/transient.ts";
import { KEY_BINDING, ORG_BINDING } from "@/backend/binding.ts";
import { IMPLICIT_POLICY, policyOf } from "@/backend/org-policy.ts";
import { type Confirmation, type PayerChoice, resolvePayer } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { ourWords } from "@/backend/our-words.ts";

/** CLOUD_PAYERS are the payers cloud Start can run on today: the org's key, which the Worker's adapter holds. */
export const CLOUD_PAYERS: Payer[] = ["org"];

const SAVED: Record<string, Payer> = { [ORG_BINDING]: "org", [KEY_BINDING]: "personal" };

/** payerChoice reads a person's saved default and the org's policy, beside a one-run choice and the usable payers. */
export async function payerChoice(
  bindings: PersonBindings | undefined,
  once: Payer | undefined,
  usable: Payer[],
): Promise<PayerChoice> {
  if (!bindings) return { once, saved: null, policy: IMPLICIT_POLICY, usable };
  const [own, org] = await Promise.all([bindings.list(), bindings.orgBindings()]);
  const saved = own.default ? (SAVED[own.default] ?? null) : null;
  return { once, saved, policy: policyOf(org), usable };
}

/**
 * paidStart runs a Start on the payer resolvePayer picks. When that payer cannot pay, or fails while starting, it
 * answers a Confirmation instead of trying another: the person's yes comes back as a one-run choice of `instead`.
 */
export async function paidStart(
  choice: PayerChoice,
  run: (payer: Payer) => Promise<void>,
): Promise<Confirmation | undefined> {
  const resolved = resolvePayer(choice);
  if (resolved.kind === "refuse") throw new Said(resolved.reason);
  if (resolved.kind === "confirm")
    return { wanted: resolved.wanted, instead: resolved.instead, reason: resolved.reason };
  try {
    await run(resolved.payer);
    return undefined;
  } catch (error) {
    // Ask the order again without the payer that failed, pinned to it, so the answer can only be a question.
    const usable = choice.usable.filter((payer) => payer !== resolved.payer);
    const message = ourWords(error, "the session did not start");
    const again = resolvePayer({ ...choice, once: resolved.payer, usable }, message.slice(0, 200));
    if (again.kind !== "confirm") throw error;
    return { wanted: again.wanted, instead: again.instead, reason: again.reason };
  }
}
