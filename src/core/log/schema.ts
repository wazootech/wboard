import { EVENT_KINDS, type EventKind } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";
import { BODY_KEYS, checkValues } from "@/core/log/values.ts";
import { ITEM_KEYS, subjectItemProblem } from "@/core/scm/event-ref.ts";

/** DELEGATION_TERM_KEYS are the keys a draft and a grant both log: who delegates and the terms as granted. */
const DELEGATION_TERM_KEYS = [
  "delegation_kind",
  "terms_hash",
  "delegator",
  "repo",
  "payer",
  "budget_cents",
  "expires_at",
  "max_write_runs",
  "bits",
  "model",
  "models",
  "supersedes",
  "envelope_hash",
  "sources",
] as const;

/** CHECKPOINT_KEYS are the keys a seal event logs: hashes, refs and counts, never a path or a diff. */
const CHECKPOINT_KEYS = [
  "content_hash",
  "scope_count",
  "repository",
  "end_ref",
  "patch_identity",
  "authored_paths_hash",
  "path_count",
  "scope_status",
  "capture_failure",
  "provider_end",
  "supersedes",
  "parent_seal",
] as const;

/**
 * DETAIL_KEYS is the closed list of `detail` keys each kind may carry. A kind not listed carries none. Each emitting
 * slice adds its kinds here, so a new key is a reviewed change. No key names a login or a token.
 */
export const DETAIL_KEYS: Partial<Record<EventKind, readonly string[]>> = {
  delegation_draft_created: [...DELEGATION_TERM_KEYS],
  delegation_confirmed: ["terms_hash"],
  delegation_granted: [...DELEGATION_TERM_KEYS],
  delegation_narrowed: ["term", "value", "clears_park"],
  budget_parked: ["binding", "decision"],
  delegation_superseded: ["superseded_by"],
  run_claimed: ["adapter", "kind", "retry_of", "role", "role_commit", "role_hash"],
  attempt_started: ["ordinal", "start_reason"],
  attempt_completed: ["ordinal"],
  attempt_failed: ["ordinal"],
  run_segment_started: ["from_seq", "to_seq"],
  budget_reserved: ["cents", "payer"],
  budget_settled: ["cents", "payer"],
  spend_recorded: ["cents", "payer", "model", "input_tokens", "output_tokens", "billing", "ran_model"],
  run_started: ["state"],
  run_waiting_recorded: ["state"],
  run_activity_changed: ["state"],
  run_completed: ["state"],
  run_failed: ["state"],
  run_stopped: ["state"],
  run_lost: ["state"],
  verdict_recorded: [
    "verdict",
    "round",
    "head_sha",
    "status",
    "patch_identity",
    "content_hash",
    "producer_kind",
    "placement",
    "agent_profile",
    "author_agent_profile",
    "same_family",
    "grade",
    "finding_blocking",
    "finding_minor",
    "finding_nit",
    "old_head",
    "new_head",
    "old_base",
    "new_base",
  ],
  verdict_superseded: ["superseded_by"],
  gate_decided: [
    "outcome",
    "waiver_id",
    "definition",
    "same_family",
    "merge_refused",
    "checks",
    "verdict_status",
    "head_sha",
    "patch_identity",
  ],
  gate_overridden: [
    "reason_category",
    "head_sha",
    "patch_identity",
    "own_run",
    "unreviewed_head",
    "after_merge",
    "merge_sha",
    "merged_by_self",
  ],
  verdict_waiver_recorded: [
    "waiver_kind",
    "waiver_id",
    "patch_identity",
    "scopes",
    "reason_category",
    "waived_by",
    "own_run",
  ],
  merge_recorded: ["merge_sha"],
  decision_recorded: [
    "decision",
    "repository",
    "commit",
    "refused",
    "refused_count",
    "ignored",
    "ignored_count",
    // A person's approval or withdrawal of repository links (#250): no name, only a digest, a count and wboard's ID.
    "digest",
    "links",
    "repository_id",
  ],
  message_sent: ["from", "to", "message_kind", "priority"],
  redaction_tombstone_recorded: ["fields", "category"],
  export_recorded: ["from_seq", "to_seq", "count"],
  export_authorization_granted: ["member"],
  export_authorization_revoked: ["member"],
  checkpoint_created: [...CHECKPOINT_KEYS],
  checkpoint_sealed: [...CHECKPOINT_KEYS],
  checkpoint_settlement_recorded: ["state", "partial", "ready_count", "scope_count"],
};

const DRAFT_KEYS = [
  "kind",
  "actor",
  "subject",
  "terminal_code",
  "failure_reason",
  "activity",
  "definition_hash",
  "observed_at",
  "detail",
  "content_hashes",
  "sensitive",
];
const ACTOR_KEYS = ["kind", "profile_id", "agent_profile_id"];
const SUBJECT_KEYS = [
  "work_item",
  ...ITEM_KEYS,
  "run_id",
  "attempt_id",
  "delegation_id",
  "message_id",
  "verdict_id",
  "checkpoint_id",
  "target_run_id",
  "supersedes_seq",
];
const SENSITIVE_KEYS = ["why", "labels", "decision", "result", "evidence"];

function only(value: object, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value)) {
    if (BODY_KEYS.includes(key)) throw new Error(`an event never holds a ${key} (in ${what})`);
    if (!allowed.includes(key)) throw new Error(`${what} has no key ${key}`);
  }
}

/**
 * checkDraft refuses a draft that holds what the log never stores (#195): a message, prompt, transcript, summary, or
 * note body, or a free-text reason; a key outside its list; or a value that is not the type and size its field allows (a
 * string over 200 characters, a float, a nested value, a person key that is not a profile ID). Heartbeats and usage readings have no kind, so they are refused as
 * unknown kinds. It throws before anything is written.
 */
export function checkDraft(draft: EventDraft): void {
  if (!(EVENT_KINDS as readonly string[]).includes(draft.kind)) throw new Error(`unknown event kind ${draft.kind}`);
  only(draft, DRAFT_KEYS, "the event");
  only(draft.actor, ACTOR_KEYS, "actor");
  only(draft.subject, SUBJECT_KEYS, "subject");
  only(draft.detail, DETAIL_KEYS[draft.kind] ?? [], `${draft.kind} detail`);
  if (draft.sensitive) only(draft.sensitive, SENSITIVE_KEYS, "sensitive");
  checkValues(draft);
  const problem = subjectItemProblem(draft.subject, draft.subject.work_item);
  if (problem) throw new Error(problem);
}
