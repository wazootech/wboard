import type { NativeStatus } from "@/backend/contract.ts";

/** SessionState is where a session is in its life (#90). The last four are final: a final session never changes again. */
export type SessionState = "starting" | "running" | "waiting" | "blocked" | "completed" | "failed" | "stopped" | "lost";

/**
 * EndedBy says what ended a session: its backend reported it done, its holder released the task, wboard or a person
 * stopped it, or its lease lapsed with no word from it. A lapsed lease never counts as completed.
 */
export type EndedBy = "adapter" | "release" | "stop" | "lease-expiry";

/**
 * Cause is a machine code for why a session failed or was stopped, set by the code that moved it, never read from
 * prose: it ran too long, the provider gave up retrying, its budget ran out, or its backend reported it dead.
 */
export type Cause = "timeout" | "retries_exhausted" | "budget_reached" | "session_death";

const FINAL = new Set<SessionState>(["completed", "failed", "stopped", "lost"]);

/** isFinal says whether a session has ended for good. */
export const isFinal = (state: SessionState): boolean => FINAL.has(state);

// Idle reasons that mean the session needs a person, or more budget, before it can go on.
const BLOCKING = new Set(["requires_action", "budget_reached", "paused"]);
const FAILING = new Set(["retries_exhausted", "error"]);

/**
 * stateFromNative turns a backend's reading into a lifecycle state. `stopping` is true when wboard asked the session
 * to stop, because some backends report a stop exactly as they report a normal end of turn.
 */
export function stateFromNative(status: NativeStatus, stopping = false): SessionState {
  const reason = status.reason ?? "";
  if (status.failed || FAILING.has(reason)) return "failed";
  switch (status.state) {
    case "starting":
      return "starting";
    case "running":
      return "running";
    case "paused":
      return "blocked";
    case "idle":
      if (stopping) return "stopped";
      return BLOCKING.has(reason) ? "blocked" : "waiting";
    case "ended":
      return stopping ? "stopped" : "completed";
  }
}

/** Transition is a move to a new state and, for a final one, what caused it. */
export interface Transition {
  state: SessionState;
  endedBy?: EndedBy;
  reason?: string;
  cause?: Cause;
}

/** causeOf reads why a backend's status says a session failed, or undefined when it does not say. */
export function causeOf(status: NativeStatus): Cause | undefined {
  if (status.reason === "retries_exhausted" || status.reason === "budget_reached") return status.reason;
  return status.failed || status.reason === "error" ? "session_death" : undefined;
}

/**
 * nextState applies a transition, keeping a final state as it is: a session that ended stays ended, so a late reading
 * cannot revive it or rewrite why it ended. It returns undefined when nothing changes.
 */
export function nextState(current: SessionState, move: Transition): Transition | undefined {
  if (isFinal(current) || current === move.state) return undefined;
  if (!isFinal(move.state)) return move.reason ? { state: move.state, reason: move.reason } : { state: move.state };
  return {
    state: move.state,
    endedBy: move.endedBy ?? "adapter",
    reason: move.reason,
    ...(move.cause && { cause: move.cause }),
  };
}

/**
 * transitionFor reads a backend status as a move. A session's own report wins: done with a pull request completes it,
 * and blocked keeps it open with the reason a person needs to read.
 */
export function transitionFor(status: NativeStatus): Transition {
  if (status.report?.kind === "done") return { state: "completed", endedBy: "adapter", reason: status.report.detail };
  if (status.report?.kind === "blocked") return { state: "blocked", reason: status.report.detail };
  const state = stateFromNative(status);
  const cause = state === "failed" ? causeOf(status) : undefined;
  return { state, ...(status.reason && { reason: status.reason }), ...(cause && { cause }) };
}
