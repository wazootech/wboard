import { profileFor } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId, DelegationTerms, Resolved } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { Payer } from "@/core/spend.ts";
import type { DelegationStore } from "@/worker/delegations.ts";

/** SELF_GRANT_PATH is where a Start asks the org's PresenceObject to grant it a thin self-delegation. */
export const SELF_GRANT_PATH = "/internal/delegations/self";

/** SelfGrantRequest is what a Start knows when it needs a delegation for the run it is about to reserve. */
export interface SelfGrantRequest {
  task: string;
  model: string;
  payer: Payer;
  budgetCents: number;
  userId: number;
  login: string;
  /** intentKey is the run's own, so a repeated Start gets the delegation it was first granted. */
  intentKey: string;
}

/** SELF_TTL_MS is how long a self-delegation takes new runs: a day, long enough for fixers and reviewers to follow. */
const SELF_TTL_MS = 86_400_000;

const shipped = <T>(value: T): Resolved<T> => ({ value, layer: "shipped-default" });

/** selfTerms are the terms of a Start's own delegation: the person's run, on this task, at the cap Start reserves. */
function selfTerms(request: SelfGrantRequest, profile: ProfileId, now: number): DelegationTerms {
  const org = request.payer === "org";
  const approval = { by: profile, at: now, reason: "chose this payer at Start" };
  return {
    workItem: request.task,
    repo: request.task.split("#")[0] ?? request.task,
    payer: shipped({ payer: request.payer, owner: org ? "org" : profile, ...(org ? {} : { approval }) }),
    budgetCeilingCents: shipped(request.budgetCents),
    expiresAt: shipped(now + SELF_TTL_MS),
    maxWriteRuns: shipped(5),
    bits: shipped({ edit: true, shell: true, network: true, externalWrite: true, merge: false }),
    model: shipped({ allow: [request.model], chosen: request.model }),
    definitionHash: null,
    sourceHashes: null,
    envelopeHash: null,
    fallbackPayers: [],
    secretNames: [],
    exitPredicate: null,
  };
}

/**
 * selfGrant signs and grants a thin delegation from a person to their own Start, and returns its ID. A repeat of one
 * intent returns the delegation first granted. Without a signing key it refuses, so a Start fails closed.
 */
export function selfGrant(
  store: DelegationStore,
  key: Uint8Array | null,
  org: string,
  profile: ProfileId,
  request: SelfGrantRequest,
  now = Date.now(),
): string {
  if (!key) throw new Error("delegations need SESSION_SECRET, which is not set");
  const granted = selfTerms(request, profile, now);
  const id = `dlg_${crypto.randomUUID()}` as DelegationId;
  const base = { org, id, delegator: profile, termsHash: termsHash(granted) };
  const delegation: Delegation = {
    ...base,
    status: "draft",
    kind: "self",
    granted,
    effective: granted,
    signature: signatureOf(key, base),
    parent: null,
    intentKey: request.intentKey,
  };
  return store.grant(delegation, profile).id;
}

/** handleSelfGrant answers `POST /internal/delegations/self` with `{ id }`, or a 409 with the reason it refused. */
export async function handleSelfGrant(
  request: Request,
  store: DelegationStore,
  secret: string | undefined,
  org: string,
  kv: VaultStorage,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const body = (await request.json()) as SelfGrantRequest;
    const who = { login: body.login, userId: body.userId };
    const { id: profile } = profileFor(kv, who, Date.now, { refreshLogin: false });
    return Response.json({ id: selfGrant(store, secret ? signingKey(secret) : null, org, profile, body) });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
