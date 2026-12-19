import { labelOf } from "@/core/delegation/bits.ts";
import { retryWithin } from "@/core/delegation/retry.ts";
import { signatureOf, signingKey } from "@/core/delegation/sign.ts";
import { openFor } from "@/core/delegation/transitions.ts";
import { startTerms, type StartTermsView } from "@/core/delegation/start-terms.ts";
import type { Delegation, DelegationId } from "@/core/delegation/types.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RunRecord } from "@/core/run.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { type Reservation, reserveStart } from "@/worker/reserve.ts";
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

const MINE = "the work item's open delegation belongs to someone else; supersede it or ask them";

/** Undo carries a reservation that is not new out of the transaction, so the grant it followed rolls back. */
class Undo extends Error {
  constructor(readonly reservation: Reservation) {
    super("not a new run");
  }
}

function checked(request: StartGrantRequest): string | undefined {
  const { run, models } = request;
  if (typeof run?.task !== "string" || !/^[^/\s]+\/[^#\s]+#\d+$/.test(run.task)) return "name a task as owner/repo#123";
  if (typeof run.userId !== "number" || typeof run.pilot !== "string") return "a run names its pilot";
  if (run.payer !== "org" && run.payer !== "personal") return "pick who pays";
  if (!Array.isArray(models) || !models.includes(run.model)) return `${run.model} is not allowed`;
  if (request.termsHash !== undefined && typeof request.termsHash !== "string") return "termsHash is a string";
  if (request.supersedes !== undefined && typeof request.supersedes !== "string") return "supersedes is a string";
  return undefined;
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
  const { run } = request;
  const same = deps.sessions.byIntent(run.intentKey);
  if (same && !request.preview) return { kind: "existing", session: same };
  const holder = deps.sessions.live().find((record) => record.task === run.task);
  if (holder && !request.preview) return { kind: "conflict", holder };
  const profile = profileFor(deps.kv, { login: run.pilot, userId: run.userId }, deps.now, { refreshLogin: false }).id;
  const open = request.supersedes ? undefined : openFor(deps.delegations.forTask(run.task));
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
  });
  if (!shown.ok) throw new Error(`org policy refuses ${shown.refusal.term}: ${shown.refusal.reason}`);
  const { view } = shown;
  if (request.preview) return { kind: "terms", ...view };
  if (request.termsHash !== undefined && request.termsHash !== view.termsHash)
    return { kind: "changed", changed: ["terms"], ...view };
  return grantAndReserve(deps, request, view, profile);
}

/**
 * continueUnder runs a Start under the work item's open delegation: a preview shows its terms, a Start inside them
 * reserves under it, and one that would widen them returns the refusal and grants nothing.
 */
function continueUnder(
  deps: StartGrantDeps,
  request: StartGrantRequest,
  open: Delegation,
  profile: ProfileId,
): StartResult {
  const { run } = request;
  if (open.delegator !== profile) throw new Error(MINE);
  const { effective } = open;
  const writeRuns = deps.sessions.forTask(run.task).filter((r) => r.delegation === open.id && !r.review).length;
  const continues = { delegation: open.id, writeRuns, max: effective.maxWriteRuns.value };
  const org = run.payer === "org";
  const labels = { bits: labelOf(effective.bits.value), payer: org ? "the org pays" : "you pay" };
  const view: StartTermsView = { terms: effective, termsHash: open.termsHash, labels, continues };
  if (request.preview) return { kind: "terms", ...view };
  const ceiling = effective.budgetCeilingCents.value;
  const { remainingCents } = deps.sessions.spendFor(open.id, ceiling);
  const check = retryWithin(effective, { ...run, remainingCents });
  if (!check.ok) return { kind: "changed", changed: [check.term], reason: check.reason, ...view };
  return reserveStart(deps.sessions, { ...run, delegation: open.id, profile }, deps.delegations);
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
      const granted = deps.delegations.grant(delegation, profile);
      const reservation = reserveStart(deps.sessions, { ...run, delegation: granted.id, profile }, deps.delegations);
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
