import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { SessionStore } from "@/worker/sessions.ts";

/**
 * Reservation is what reserving a start found (#91):
 *
 * - `new`: no session held the intent or the task, so this one is now registered as `starting` and the caller may pay
 *   for a backend session.
 * - `existing`: the same intent was already started; here is that session, and nothing new may be paid for.
 * - `conflict`: another intent's session is still live on the task.
 * - `refused`: the run has no granted delegation (#265), so nothing was registered and nothing may be paid for.
 */
export type Reservation =
  | { kind: "refused"; reason: string }
  | { kind: "new"; session: SessionRecord }
  | { kind: "existing"; session: SessionRecord }
  | { kind: "conflict"; holder: SessionRecord };

/**
 * reserveStart registers a session for an intent unless one exists. It does no I/O between reading and writing, and a
 * Durable Object runs one request at a time, so two racing Starts for one task always leave one session.
 */
export function reserveStart(store: SessionStore, wanted: SessionRecord, delegations?: DelegationStore): Reservation {
  const same = store.byIntent(wanted.intentKey);
  if (same) return { kind: "existing", session: same };
  if (!wanted.delegation) return { kind: "refused", reason: "a run needs a delegation" };
  const session: SessionRecord = { ...wanted, state: "starting" };
  try {
    store.admit(session);
  } catch (error) {
    return { kind: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
  const holder = store.live().find((record) => record.task === wanted.task);
  if (holder) return { kind: "conflict", holder };
  const over = ceilingRefusal(store, delegations, session);
  if (over) return { kind: "refused", reason: over };
  store.add(session);
  return { kind: "new", session };
}

/**
 * ceilingRefusal parks the delegation and returns why when the run's cap does not fit in what the delegation has left
 * (#268). It switches no payer and starts nothing; a person decides whether to supersede, narrow, or retract.
 */
function ceilingRefusal(store: SessionStore, delegations: DelegationStore | undefined, run: SessionRecord) {
  if (!delegations || !run.delegation) return undefined;
  const id = run.delegation as DelegationId;
  const ceiling = delegations.guard(id).effective.budgetCeilingCents.value;
  const { remainingCents } = store.spendFor(id, ceiling);
  if (run.adapter === HOST_ADAPTER || run.budgetCents <= remainingCents) return undefined;
  delegations.park(id, "ceiling", "supersede");
  return `the delegation's budget ceiling is reached (${remainingCents} of ${ceiling} cents left)`;
}

const STATUS: Record<Reservation["kind"], number> = { new: 201, existing: 200, conflict: 409, refused: 403 };

/** reservationResponse answers a reserve request: 201 for a new session, 200 for the same intent, 409 for a conflict, 403 for a refusal. */
export function reservationResponse(reservation: Reservation): Response {
  return Response.json(reservation, { status: STATUS[reservation.kind] });
}
