import type { DefinitionStamp } from "@/core/definition/types.ts";
import { checked } from "@/worker/start-check.ts";
import { signatureOf, signingKey } from "@/core/delegation/sign.ts";
import { openFor } from "@/core/delegation/transitions.ts";
import { renamed } from "@/core/scm/github.ts";
import { startTerms, type StartTermsView } from "@/core/delegation/start-terms.ts";
import type { Delegation, DelegationId } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { endsOf, supersedeRefusal } from "@/worker/delegation-supersede.ts";
import { liveRefusal, type Reservation, reserveStart } from "@/worker/reserve.ts";
import { continueUnder } from "@/worker/start-continue.ts";
import type { RunStore } from "@/worker/runs.ts";
import { profileFor } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** START_GRANT_PATH is where a Start asks the org's PresenceObject to grant its delegation and reserve its run in one step. */
export const START_GRANT_PATH = "/internal/delegations/start";

/** StartGrantRequest is what a Start sends: the run it wants, and the terms it showed or is about to show. */
export interface StartGrantRequest {
  /** run is the wanted run, with no delegation: the grant gives it one. Its task, model, payer, and pilot are the terms' inputs. */
  run: RunRecord;
  /** models is the org's model allowlist, the envelope the picked model must sit in. */
  models: string[];
  /** payerReason says why this payer pays, shown with the terms and recorded as the approval when it is not the org. */
  payerReason?: string;
  /** termsHash is the hash of the terms the person saw. Without it the request is a thin grant for a host run. */
  termsHash?: string;
  /** preview asks for the terms and their hash only: nothing is granted or reserved. */
  preview?: boolean;
  /** supersedes names the open delegation these terms replace, when a person starts with new terms. */
  supersedes?: string;
  /** owner says the requester is an org owner. Only the Worker sets it, from their GitHub membership (#335). */
  owner?: boolean;
  /** definition is the identity the terms are stamped with (#303). */
  definition?: DefinitionStamp;
  /** repo is the repository the Worker read for the work item before this request (#250). */
  repo?: RepoId;
}

/** StartResult is a reservation, the terms a preview asked for, or the new terms when the shown ones no longer hold. */
export type StartResult =
  | Reservation
  | ({ kind: "terms" } & StartTermsView)
  | ({ kind: "changed"; changed: string[]; reason?: string } & StartTermsView);

/** StartGrantDeps is what granting and reserving one Start needs inside the object. */
export interface StartGrantDeps {
  delegations: DelegationStore;
  sessions: RunStore;
  /** key signs the delegation; null without SESSION_SECRET, which fails a Start closed. */
  key: Uint8Array | null;
  org: string;
  kv: VaultStorage;
  now: () => number;
}

/** Undo carries a reservation that is not new out of the transaction, so the grant it followed rolls back. */
class Undo extends Error {
  constructor(readonly reservation: Reservation) {
    super("not a new run");
  }
}

/**
 * startGrant grants the delegation of a Start and reserves its run in one transaction. It returns the existing run for
 * a repeated intent, and refuses a task another live run holds, before granting anything. When the shown `termsHash`
 * no longer matches, it returns the new terms and grants nothing. A reservation that is not new rolls the grant back,
 * so a refused Start leaves no orphan delegation.
 */
export function startGrant(deps: StartGrantDeps, request: StartGrantRequest): StartResult {
  const bad = checked(request);
  if (bad) throw new Error(bad);
  // Starting with new terms is its own intent, so it is not mistaken for the Start it replaces.
  const run = request.supersedes
    ? { ...request.run, intentKey: `${request.run.intentKey}|${request.supersedes}` }
    : request.run;
  const same = deps.sessions.byIntent(run.intentKey);
  if (same && !request.preview) return { kind: "existing", session: same };
  const holder = deps.sessions.liveOn(run.task, undefined, request.repo);
  if (holder && !request.preview) return { kind: "conflict", holder };
  // A preview offers no new terms that would then meet the run under the other name (#250).
  if (holder && renamed(holder.task, run.task))
    throw new Error(liveRefusal(run.task, holder, "run", request.repo !== undefined));
  const profile = profileFor(deps.kv, { login: run.pilot, userId: run.userId }, deps.now, { refreshLogin: false }).id;
  const all = deps.delegations.forTask(run.task, request.repo);
  const id = request.supersedes;
  const by = { profile, owner: request.owner === true, task: run.task, proven: request.repo !== undefined };
  const refusal = id && supersedeRefusal(all, id, by);
  if (refusal) return { kind: "refused", reason: refusal };
  // One granted under the very name asked for is continued first; one under another still counts as open (#250).
  const exact = all.filter((d) => d.granted.workItem === run.task);
  const open = request.supersedes ? undefined : (openFor(exact) ?? openFor(all));
  if (open) return continueUnder(deps, request, open, profile);
  const shown = startTerms({
    task: run.task,
    model: run.model,
    models: request.models,
    payer: run.payer,
    payerReason: request.payerReason,
    budgetCents: run.budgetCents,
    profile,
    now: deps.now(),
    definition: request.definition,
  });
  if (!shown.ok) throw new Error(`org policy refuses ${shown.refusal.term}: ${shown.refusal.reason}`);
  const view = { ...shown.view, ...(id && { ends: endsOf(all, id, run.task) }) };
  if (request.preview) return { kind: "terms", ...view };
  if (request.termsHash !== undefined && request.termsHash !== view.termsHash)
    return { kind: "changed", changed: ["terms"], ...view };
  return grantAndReserve(deps, { ...request, run }, view, profile);
}

function grantAndReserve(
  deps: StartGrantDeps,
  request: StartGrantRequest,
  view: StartTermsView,
  profile: ProfileId,
): StartResult {
  if (!deps.key) throw new Error("delegations need SESSION_SECRET, which is not set");
  const { run } = request;
  const base = { org: deps.org, id: `dlg_${crypto.randomUUID()}` as DelegationId, delegator: profile };
  const delegation: Delegation = {
    ...base,
    termsHash: view.termsHash,
    status: "draft",
    kind: "self",
    granted: view.terms,
    effective: view.terms,
    signature: signatureOf(deps.key, { ...base, termsHash: view.termsHash }),
    parent: null,
    intentKey: run.intentKey,
    ...(request.supersedes && { supersedes: request.supersedes as DelegationId }),
  };
  try {
    return deps.delegations.events.atomically(() => {
      const granted = deps.delegations.grant(delegation, profile, request.repo);
      const wanted = { ...run, delegation: granted.id, profile };
      const reservation = reserveStart(deps.sessions, wanted, deps.delegations, request.repo);
      if (reservation.kind !== "new") throw new Undo(reservation);
      return reservation;
    });
  } catch (error) {
    if (error instanceof Undo) return error.reservation;
    throw error;
  }
}

/** handleStartGrant answers `POST /internal/delegations/start`: 200 or 201 with a result, 409 for a conflict or changed terms, 403 refused. */
export async function handleStartGrant(
  request: Request,
  delegations: DelegationStore,
  sessions: RunStore,
  env: { SESSION_SECRET?: string },
  org: string,
  kv: VaultStorage,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const key = env.SESSION_SECRET ? signingKey(env.SESSION_SECRET) : null;
    const deps = { delegations, sessions, key, org, kv, now: Date.now };
    const result = startGrant(deps, (await request.json()) as StartGrantRequest);
    const status = { new: 201, existing: 200, terms: 200, conflict: 409, changed: 409, refused: 403 }[result.kind];
    return Response.json(result, { status });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
