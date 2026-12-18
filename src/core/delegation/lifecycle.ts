import type { EventKind } from "@/core/log/enums.ts";
import type { DelegationStatus } from "@/core/delegation/types.ts";

/** Action is one lifecycle transition a delegation can take. */
export type Action = "confirm" | "park" | "clear" | "supersede" | "expire" | "retract";

/** DelegationEventKind is a #195 log kind a delegation state change appends. */
export type DelegationEventKind = Extract<
  EventKind,
  | "delegation_draft_created"
  | "delegation_confirmed"
  | "delegation_granted"
  | "delegation_narrowed"
  | "budget_parked"
  | "delegation_superseded"
  | "delegation_expired"
  | "delegation_retracted"
>;

type Table = Readonly<Record<DelegationStatus, Partial<Record<Action, DelegationStatus>>>>;

/** TRANSITIONS is the lifecycle table: from a status, which actions are legal and where they lead. */
export const TRANSITIONS: Table = {
  draft: { confirm: "granted", retract: "retracted" },
  granted: { park: "parked", supersede: "superseded", expire: "expired", retract: "retracted" },
  parked: { clear: "granted", supersede: "superseded", expire: "expired", retract: "retracted" },
  superseded: {},
  retracted: {},
  expired: {},
};

/** EVENT_FOR names the event each action appends. Manual Start appends `delegation_granted` directly. */
export const EVENT_FOR: Readonly<Record<Action, DelegationEventKind>> = {
  confirm: "delegation_confirmed",
  park: "budget_parked",
  clear: "delegation_narrowed",
  supersede: "delegation_superseded",
  expire: "delegation_expired",
  retract: "delegation_retracted",
};

/** transition returns the next status for an action, or null when the action is illegal from `from`. */
export function transition(from: DelegationStatus, action: Action): DelegationStatus | null {
  return TRANSITIONS[from][action] ?? null;
}

/** isTerminal reports whether a status has no way out. */
export function isTerminal(status: DelegationStatus): boolean {
  return Object.keys(TRANSITIONS[status]).length === 0;
}

/** acceptsNewRuns reports whether runs and reservations may be created under a status. Only granted does. */
export function acceptsNewRuns(status: DelegationStatus): boolean {
  return status === "granted";
}

/** isExpired is derived at every check, so it fails closed: expired at `expiresAt` exactly, and whenever either value is not a number. */
export function isExpired(now: number, expiresAt: number): boolean {
  return !(now < expiresAt);
}
