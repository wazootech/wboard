import { signingKey } from "@/core/delegation/sign.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { RunStore } from "@/worker/runs.ts";
import { startGrant, type StartGrantDeps, type StartGrantRequest } from "@/worker/start-grant.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** StartGrantStores is what the object lends one Start: its stores, its storage and the leases it holds. */
export interface StartGrantStores {
  delegations: DelegationStore;
  sessions: RunStore;
  kv: VaultStorage;
  held: NonNullable<StartGrantDeps["held"]>;
}

/** handleStartGrant answers `POST /internal/delegations/start`: 200 or 201 with a result, 409 for a conflict or changed terms, 403 refused. */
export async function handleStartGrant(
  request: Request,
  stores: StartGrantStores,
  env: { SESSION_SECRET?: string },
  org: string,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const key = env.SESSION_SECRET ? signingKey(env.SESSION_SECRET) : null;
    const asked = (await request.json()) as StartGrantRequest;
    const result = startGrant({ ...stores, key, org, now: Date.now }, asked);
    const status = { new: 201, existing: 200, terms: 200, conflict: 409, changed: 409, refused: 403 }[result.kind];
    return Response.json(result, { status });
  } catch (error) {
    return Response.json({ error: ourWords(error, `could not start: ${INSIDE}`) }, { status: 409 });
  }
}
