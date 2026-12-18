import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { DelegationId, DelegationTerms } from "@/core/delegation/types.ts";

const DELEGATOR = "prof_00000000-0000-4000-8000-000000000007";

/**
 * grantDelegation grants a self-delegation for one work item in an org's PresenceObject, signed under the key derived
 * from `secret`, so a run can then be reserved under it (#265). It throws unless the object grants it.
 */
export async function grantDelegation(
  stub: {
    fetch(url: string, init: { method: string; body: string }): Promise<{ status: number; text(): Promise<string> }>;
  },
  secret: string,
  id: string,
  workItem: string,
): Promise<void> {
  const layer = "shipped-default" as const;
  const terms: DelegationTerms = {
    workItem,
    repo: workItem.split("#")[0] ?? workItem,
    payer: { value: { payer: "org", owner: "org" }, layer },
    budgetCeilingCents: { value: 500, layer },
    expiresAt: { value: Date.now() + 3_600_000, layer },
    maxWriteRuns: { value: 3, layer },
    bits: { value: { edit: true, shell: false, network: false, externalWrite: true, merge: false }, layer },
    model: { value: { allow: ["m"], chosen: "m" }, layer },
    definitionHash: null,
    sourceHashes: null,
    envelopeHash: null,
    fallbackPayers: [],
    secretNames: [],
    exitPredicate: null,
  };
  const base = { org: "acme", id: id as DelegationId, delegator: DELEGATOR as never, termsHash: termsHash(terms) };
  const delegation = {
    ...base,
    status: "draft",
    kind: "self",
    granted: terms,
    effective: terms,
    signature: signatureOf(signingKey(secret), base),
    parent: null,
    intentKey: `smoke-${id}`,
  };
  const body = JSON.stringify({ delegation, by: DELEGATOR });
  const response = await stub.fetch("https://presence.internal/internal/delegations/", { method: "POST", body });
  if (response.status !== 200) throw new Error(`granting ${id} got HTTP ${response.status}: ${await response.text()}`);
}
