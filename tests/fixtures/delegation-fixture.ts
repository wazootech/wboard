import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId, DelegationTerms } from "@/core/delegation/types.ts";
import { ORG_HEADER } from "@/worker/route.ts";

/** ADA is the delegator the fixtures sign for. */
export const ADA = "prof_00000000-0000-4000-8000-000000000042" as const;

/** termsFor are the terms of a delegation for one work item: $5, an hour from `now`, and finite everywhere. */
export function termsFor(workItem: string, now = Date.now()): DelegationTerms {
  return {
    workItem,
    repo: workItem.split("#")[0] ?? workItem,
    payer: { value: { payer: "org", owner: "org" }, layer: "shipped-default" },
    budgetCeilingCents: { value: 500, layer: "shipped-default" },
    expiresAt: { value: now + 3_600_000, layer: "shipped-default" },
    maxWriteRuns: { value: 3, layer: "shipped-default" },
    bits: {
      value: { edit: true, shell: false, network: false, externalWrite: true, merge: false },
      layer: "shipped-default",
    },
    model: { value: { allow: ["model-a"], chosen: "model-a" }, layer: "shipped-default" },
    definitionHash: null,
    sourceHashes: null,
    envelopeHash: null,
    fallbackPayers: [],
    secretNames: [],
    exitPredicate: null,
  };
}

/** grantThrough grants a delegation for a work item in an org's PresenceObject, as its route does, and says if it did. */
export async function grantThrough(
  stub: { fetch(request: Request): Promise<Response> },
  org: string,
  secret: string,
  id: string,
  workItem: string,
): Promise<boolean> {
  const delegation = signedDelegation(secret, org, id, workItem);
  const request = new Request("https://presence.internal/internal/delegations/", {
    method: "POST",
    headers: { [ORG_HEADER]: org },
    body: JSON.stringify({ delegation, by: ADA }),
  });
  return (await stub.fetch(request)).status === 200;
}

/** signedDelegation is a draft delegation for a work item, signed under the key derived from `secret`. */
export function signedDelegation(secret: string, org: string, id: string, workItem: string, now?: number): Delegation {
  const terms = termsFor(workItem, now);
  const base = { org, id: id as DelegationId, delegator: ADA, termsHash: termsHash(terms) };
  return {
    ...base,
    status: "draft",
    kind: "self",
    granted: terms,
    effective: terms,
    signature: signatureOf(signingKey(secret), base),
    parent: null,
    intentKey: `intent-${id}`,
  };
}
