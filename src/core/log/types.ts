import type { ActorKind, EventKind, FailureReason, TerminalCode } from "@/core/log/enums.ts";

/** Raw is a value a newer writer stored that this reader does not know. It is kept exactly and counted, never coerced. */
export interface Raw {
  unknown: string;
}

/** Actor is who caused the event. */
export interface Actor {
  kind: ActorKind;
  /** The accountable person's profile ID (#192 Q1). Never a GitHub login or account ID. Null for system events. */
  profile_id: string | null;
  /** Agent profile descriptor (#192, #199). Reserved: null until #192 lands. */
  agent_profile_id: string | null;
}

/** SubjectRefs names what the event is about. Fields a slice has not built yet are reserved and null. */
export interface SubjectRefs {
  /** Lower-case `owner/repo#123`. */
  work_item: string | null;
  /** `work_item` by reference (#250), as ItemFields: all four or none, never null, never defaulted. */
  repo_id?: string;
  repo_binding?: string;
  item_kind?: string;
  item_id?: string;
  /** Today the registry record ID (`ws_…`), which #191 keeps as the run ID. */
  run_id: string | null;
  attempt_id: string | null; // reserved, #191
  delegation_id: string | null; // reserved, #192
  message_id: string | null;
  verdict_id: string | null; // reserved, #199
  checkpoint_id: string | null; // reserved, #200
  target_run_id: string | null; // reserved, #201
  /** The event this one supersedes or tombstones. */
  supersedes_seq: number | null;
}

/** ContentHash commits to a body held outside the log. The salt sits beside the body and never enters the log. */
export interface ContentHash {
  field: "message_body";
  alg: "hmac-sha256";
  hex: string;
}

/** SensitiveFields is the decision-trail metadata a tombstone can redact. */
export interface SensitiveFields {
  why?: string;
  labels?: Record<string, string>;
  decision?: string;
  result?: string;
  evidence?: string;
}

/** EventDraft is what an emitter supplies. The store adds sequence, hashes, and recorded time. */
export interface EventDraft {
  kind: EventKind;
  actor: Actor;
  subject: SubjectRefs;
  terminal_code: TerminalCode | null;
  failure_reason: FailureReason | null;
  /** Holder activity (#189), such as `blocked`. Writers never write `phase`. */
  activity: string | null;
  /** The resolved definition hash (#194). Null until #194 lands. */
  definition_hash: string | null;
  /** When the source saw it happen, in ms. */
  observed_at: number;
  /** Kind-specific scalars from a closed per-kind key list: state, payer, cents, model slug, merge SHA, and so on. */
  detail: Record<string, string | number | boolean | null>;
  content_hashes: ContentHash[];
  /** Sensitive metadata (#195): why text, labels, decision detail, evidence pointers. Stored apart. */
  sensitive: SensitiveFields | null;
}

/** LogEvent is one stored event. */
export interface LogEvent extends EventDraft {
  schema_version: number;
  org: string;
  /** Per-org sequence, starting at 1, never reused. */
  seq: number;
  /** `evt_<seq>`. The ID doubles as a cursor. */
  id: string;
  /** Per-run sequence beside the org sequence, or null for an event with no run. */
  run_seq: number | null;
  /** The object's clock when the event was appended, in ms. */
  recorded_at: number;
  /** HMAC-SHA-256 under a per-event salt over `sensitive`, so redacting it leaves the chain intact. Null when there is none. */
  sensitive_digest: string | null;
  /** The previous event's `event_hash`, or the org's genesis hash for seq 1. */
  prev_hash: string;
  event_hash: string;
}

/** ReadEvent is a LogEvent as a reader sees it: `kind`, `terminal_code`, `failure_reason`, and `activity` may be Raw. */
export type ReadEvent = Omit<LogEvent, "kind" | "terminal_code" | "failure_reason" | "activity"> & {
  kind: EventKind | Raw;
  terminal_code: TerminalCode | Raw | null;
  failure_reason: FailureReason | Raw | null;
  activity: string | Raw | null;
};
