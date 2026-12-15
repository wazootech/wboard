import type { Binding, ScopeBindings } from "@/backend/binding.ts";
import { CAPABILITIES } from "@/backend/managed-agents.ts";
import type { OrgPolicy } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";

/**
 * An org's payer policy (#93) is stored as its own bindings, `bindings:org`: one binding per payer it offers, and its
 * default binding as the payer it prefers. No org binding holds a secret.
 */

/** ORG_KEY_BINDING is the org binding for the org's own key, the Worker variable ORG_KEY_REF names. */
export const ORG_KEY_BINDING = "org-key";

/** PERSONAL_KEYS_BINDING is the org binding that lets members pay with their own keys, each in their own vault. */
export const PERSONAL_KEYS_BINDING = "personal-keys";

/** ORG_KEY_REF points at the Worker variable that holds the org's key. The value is never copied into storage. */
export const ORG_KEY_REF = "env:ANTHROPIC_API_KEY";

/** IMPLICIT_POLICY is the policy of an org that never saved one: both payers offered, and the org pays by default. */
export const IMPLICIT_POLICY: OrgPolicy = { offers: ["org", "personal"], default: "org" };

const ID_OF: Record<Payer, string> = { org: ORG_KEY_BINDING, personal: PERSONAL_KEYS_BINDING };

function orgBinding(payer: Payer, now: number): Binding {
  return {
    id: ID_OF[payer],
    scope: "org",
    adapter: "managed-agents",
    harness: "claude",
    provider: "anthropic",
    model: null,
    payer,
    credentialKind: "api-key",
    // A member's key lives in their own vault, under their own binding, so this one points at nothing.
    credentialRef: payer === "org" ? ORG_KEY_REF : null,
    verification: { state: "unverified" },
    health: { state: "unknown" },
    capabilities: CAPABILITIES,
    meta: {},
    updatedAt: now,
  };
}

/** policyOf reads an org's policy from its bindings, or IMPLICIT_POLICY when it has none. */
export function policyOf(doc: ScopeBindings): OrgPolicy {
  if (doc.bindings.length === 0) return IMPLICIT_POLICY;
  const offers = (["org", "personal"] as const).filter((payer) => doc.bindings.some((b) => b.payer === payer));
  const preferred = doc.bindings.find((binding) => binding.id === doc.default)?.payer ?? null;
  return { offers, default: preferred };
}

/** policyBindings is the org bindings that store a policy. */
export function policyBindings(policy: OrgPolicy, now: number): ScopeBindings {
  const bindings = policy.offers.map((payer) => orgBinding(payer, now));
  return { default: policy.default ? ID_OF[policy.default] : null, bindings };
}

/** parsePolicy checks a policy sent by a person: at least one payer offered, and a default among them. */
export function parsePolicy(body: unknown): OrgPolicy | undefined {
  const doc = body as { offers?: unknown; default?: unknown } | null;
  const payers = ["org", "personal"];
  const offers = Array.isArray(doc?.offers) ? doc.offers : [];
  if (offers.length === 0 || offers.some((payer) => !payers.includes(payer))) return undefined;
  const unique = payers.filter((payer) => offers.includes(payer)) as Payer[];
  const preferred = doc?.default ?? null;
  if (preferred !== null && !unique.includes(preferred as Payer)) return undefined;
  return { offers: unique, default: preferred as Payer | null };
}
