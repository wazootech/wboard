import type { DefinitionStamp } from "@/core/definition/types.ts";
import { checked } from "@/worker/start-check.ts";
import { signatureOf } from "@/core/delegation/sign.ts";
import { openFor } from "@/core/delegation/transitions.ts";
import { renamed } from "@/core/scm/github.ts";
import type { StartTermsView } from "@/core/delegation/start-terms.ts";
import type { Delegation, DelegationId } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RunRecord } from "@/core/run.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { endsOf, supersedeRefusal } from "@/worker/delegation-supersede.ts";
import { claimOf, leaseRefusal } from "@/worker/lease-refusal.ts";
import { afterWithdrawn, liveRefusal, type Reservation, reserveStart } from "@/worker/reserve.ts";
import { shownTerms } from "@/worker/start-refs.ts";
import { continueUnder } from "@/worker/start-continue.ts";
import type { RunStore } from "@/worker/runs.ts";
import { profileFor } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { Said } from "@/core/scm/transient.ts";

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
  /** held lists the presence leases held now; without it none is checked. */
  held?: () => PresenceRecord[];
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
  if (bad) throw new Said(bad);
  // Starting with new terms is its own intent, so it is not mistaken for the Start it replaces.
  const asked = request.supersedes ? `${request.run.intentKey}|${request.supersedes}` : request.run.intentKey;
  const run = {
    ...request.run,
    intentKey: afterWithdrawn(deps.sessions, deps.delegations, asked),
  };
  const same = deps.sessions.byIntent(run.intentKey);
  if (same && !request.preview) return { kind: "existing", session: same };
  const holder = deps.sessions.liveOn(run.task, undefined, request.repo);
  const held = holder?.delegation ? deps.delegations.get(holder.delegation)?.status : undefined;
  const stopping = held === "retracted";
  if (holder && !request.preview) return { kind: "conflict", holder, stopping };
  // A preview offers no new terms that would then meet the run under the other name (#250).
  if (holder && renamed(holder.task, run.task))
    throw new Said(liveRefusal(run.task, holder, "run", !!request.repo, stopping));
  // Refused before anything is granted or reserved: the claim would be, and its cleanup must not touch that lease.
  // A lease of this repository under another name holds the item; another repository's under this name does not (#250).
  const lease = deps.held?.().find((r) => sameTask(r.task, r.repo, run.task, request.repo));
  // The lease's own name is the one a release of it takes. Its repository comes from its run's row.
  const taken =
    lease &&
    leaseRefusal([claimOf(lease, run.task, request.repo)], { task: lease.task, pilot: run.pilot }, (id) =>
      deps.sessions.get(id),
    );
  if (taken) return { kind: "refused", reason: taken };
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
  const item = deps.delegations.events.itemRef(request.repo, run.task);
  const input = {
    task: run.task,
    model: run.model,
    models: request.models,
    payer: run.payer,
    payerReason: request.payerReason,
    budgetCents: run.budgetCents,
    profile,
    now: deps.now(),
    definition: request.definition,
  };
  const shown = shownTerms(input, item, request.termsHash);
  if (!shown.ok) throw new Said(`org policy refuses ${shown.refusal.term}: ${shown.refusal.reason}`);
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
  if (!deps.key) throw new Said("delegations need SESSION_SECRET, which is not set");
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
