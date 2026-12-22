import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { firstAttempt, withBits } from "@/core/attempt.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import { renamed } from "@/core/scm/github.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { RunStore } from "@/worker/runs.ts";
import { predecessorOf, writeRunRefusal } from "@/worker/write-runs.ts";

/**
 * Reservation is what reserving a start found (#91):
 *
 * - `new`: no run held the intent or the task, so this one is now registered as `starting` and the caller may pay
 *   for a backend session.
 * - `existing`: the same intent was already started; here is that run, and nothing new may be paid for.
 * - `conflict`: another intent's run is still live on the task.
 * - `refused`: the run has no granted delegation (#265), or its delegation reached the write-run maximum (#299) or
 *   the budget ceiling (#268) and is now parked, so nothing was registered and nothing may be paid for.
 */
export type Reservation =
  | { kind: "refused"; reason: string }
  | { kind: "new"; session: RunRecord }
  | { kind: "existing"; session: RunRecord }
  | { kind: "conflict"; holder: RunRecord };

/** liveRefusal says why a Start meets a live run, and what to do about it. */
export function liveRefusal(task: string, holder: RunRecord, kind = "run", proven = false): string {
  const name = proven ? "an earlier name" : "which may be an earlier name";
  const as = renamed(holder.task, task) ? `, started as ${holder.task}, ${name} of this repository` : "";
  return `${task} already has a ${kind} (${holder.state})${as}; stop run ${holder.id}, then start again`;
}

/** leaseRefusal says why a new run may not claim a work item another run or session holds, or undefined when none does. */
export function leaseRefusal(held: PresenceRecord[], task: string): string | undefined {
  const lease = held.find((record) => record.task === task);
  if (!lease) return undefined;
  const until = new Date(lease.expiresAt).toISOString();
  return `${task} is held by ${lease.login} (${lease.session}) until ${until} unless renewed; stop it, then start again`;
}

/**
 * reserveStart registers a run for an intent unless one exists. It does no I/O between reading and writing, and a
 * Durable Object runs one request at a time, so two racing Starts for one task always leave one run.
 */
export function reserveStart(
  store: RunStore,
  asked: RunRecord,
  delegations?: DelegationStore,
  repo?: RepoId,
): Reservation {
  const wanted = ownKey(store, asked);
  const same = store.byIntent(wanted.intentKey);
  if (same) return { kind: "existing", session: same };
  if (!wanted.delegation) return { kind: "refused", reason: "a run needs a delegation" };
  let session: RunRecord = { ...wanted, state: "starting", attempts: wanted.attempts ?? [firstAttempt(wanted)] };
  const before = predecessorOf(store.forTask(wanted.task), session);
  if (before) session = { ...session, retryOf: before.id };
  try {
    session = withBits(session, store.admit(session));
  } catch (error) {
    return { kind: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
  // A reviewer or fixer also meets the live runs of the repository it follows. That only adds to what blocks (#250).
  const followed = store.followed(session);
  const holder =
    store.liveOn(wanted.task, wanted.delegation, repo) ??
    (followed && store.liveOn(wanted.task, wanted.delegation, followed));
  if (holder) return { kind: "conflict", holder };
  const full = writeRunRefusal(store, delegations, session);
  if (full) return { kind: "refused", reason: full };
  const over = ceilingRefusal(store, delegations, session);
  if (over) return { kind: "refused", reason: over };
  session = withPin(session, delegations);
  store.add(session, repo);
  return { kind: "new", session };
}

/**
 * ownKey gives a review or fix a key of its own when a run of another repository that had this name holds the usual one
 * (#250), the same on every try. Without a row on both sides it shares the key, as before repositories had IDs.
 */
function ownKey(store: RunStore, run: RunRecord): RunRecord {
  const followed = run.fixes?.reviewer ?? run.review?.writer;
  const holder = followed && store.byIntent(run.intentKey);
  if (!followed || !holder || !store.ofAnotherRepository(followed, holder.id)) return run;
  return { ...run, intentKey: `${run.intentKey}|${followed}` };
}

/** withPin copies the delegation's definition and envelope hashes onto the run; a null pin copies nothing (#304). */
function withPin(run: RunRecord, delegations: DelegationStore | undefined): RunRecord {
  const granted = delegations && run.delegation ? delegations.get(run.delegation)?.granted : undefined;
  if (!granted?.definitionHash || !granted.envelopeHash) return run;
  const pin = { hash: granted.definitionHash, envelope: granted.envelopeHash };
  return { ...run, definition: granted.factory ? { ...pin, factory: granted.factory } : pin };
}

/**
 * ceilingRefusal parks the delegation and returns why when the run's cap does not fit in what the delegation has left
 * (#268). It switches no payer and starts nothing; a person decides whether to supersede, narrow, or retract.
 */
function ceilingRefusal(store: RunStore, delegations: DelegationStore | undefined, run: RunRecord) {
  if (!delegations || !run.delegation) return undefined;
  const id = run.delegation as DelegationId;
  const ceiling = delegations.guard(id).effective.budgetCeilingCents.value;
  const { remainingCents } = store.spendFor(id, ceiling);
  if (run.adapter === HOST_ADAPTER || run.budgetCents <= remainingCents) return undefined;
  delegations.park(id, "ceiling", "supersede");
  return `the delegation's budget ceiling is reached (${remainingCents} of ${ceiling} cents left)`;
}

const STATUS: Record<Reservation["kind"], number> = { new: 201, existing: 200, conflict: 409, refused: 403 };

/** reservationResponse answers a reserve request: 201 for a new run, 200 for the same intent, 409 for a conflict, 403 for a refusal. */
export function reservationResponse(reservation: Reservation): Response {
  // The record rides under `run` and, for one release, `session`. TODO(#329): remove after one release
  const body = "session" in reservation ? { ...reservation, run: reservation.session } : reservation;
  return Response.json(body, { status: STATUS[reservation.kind] });
}
