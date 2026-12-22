/** EVENT_SCHEMA_VERSION is the envelope version every writer stamps. */
export const EVENT_SCHEMA_VERSION = 1;

/** EVENT_KINDS is what can happen: the 49 kinds in #195 and `gate_overridden` (#439), from delegation_draft_created to export_authorization_revoked. */
export const EVENT_KINDS = [
  "delegation_draft_created",
  "delegation_confirmed",
  "delegation_granted",
  "delegation_narrowed",
  "delegation_superseded",
  "delegation_expired",
  "delegation_retracted",
  "budget_reserved",
  "budget_parked",
  "budget_settled",
  "spend_recorded",
  "run_claimed",
  "run_segment_started",
  "run_started",
  "run_activity_changed",
  "run_waiting_recorded",
  "run_held",
  "run_hold_released",
  "run_attached",
  "run_completed",
  "run_failed",
  "run_stopped",
  "run_lost",
  "attempt_started",
  "attempt_completed",
  "attempt_failed",
  "attempt_replaced",
  "checkpoint_created",
  "checkpoint_sealed",
  "checkpoint_settlement_recorded",
  "verdict_recorded",
  "verdict_superseded",
  "verdict_countersigned",
  "verdict_waiver_recorded",
  "gate_decided",
  "gate_overridden",
  "external_write_recorded",
  "merge_recorded",
  "message_sent",
  "message_acknowledged",
  "visibility_changed",
  "decision_recorded",
  "readiness_recorded",
  "leak",
  "dropped",
  "open_constraint",
  "redaction_tombstone_recorded",
  "export_recorded",
  "export_authorization_granted",
  "export_authorization_revoked",
] as const;

/** TERMINAL_CODES is how a subject ends: a run, or a delegation (#195). */
export const TERMINAL_CODES = ["completed", "failed", "stopped", "lost", "expired", "retracted", "superseded"] as const;

/** FAILURE_REASONS is why a subject is blocked, waiting, parked, sent back, or ended adversely (#195). */
export const FAILURE_REASONS = [
  "merge_conflict",
  "review_thread_unresolved",
  "checks_failing",
  "merge_gate_blocked",
  "checks_unavailable",
  "timeout",
  "session_death",
  "provider_recovery_exhausted",
  "review_send_back",
  "stuck_replacement",
  "budget_exhausted",
  "human_stop",
  "lease_expired",
  "evidence_unsettled",
  "verifier_unavailable",
  "definition_stale",
  "retraction",
  "escape_hatch",
] as const;

/** ACTIVITIES is the holder activity this reader knows (#189). A newer writer's other value reads as Raw. */
export const ACTIVITIES = ["claimed", "coding", "blocked"] as const;

/** ACTOR_KINDS is where an event came from. */
export const ACTOR_KINDS = ["human", "agent_run", "notification", "system"] as const;

/** EventKind is what happened. */
export type EventKind = (typeof EVENT_KINDS)[number];
/** TerminalCode is how the subject ended, or null on a non-terminal event. `terminal` is derived, never stored. */
export type TerminalCode = (typeof TERMINAL_CODES)[number];
/** FailureReason is why a subject is blocked, waiting, parked, sent back, or ended adversely. */
export type FailureReason = (typeof FAILURE_REASONS)[number];
/** ActorKind is where the event came from, set from the authenticated source, never from message text. */
export type ActorKind = (typeof ACTOR_KINDS)[number];
