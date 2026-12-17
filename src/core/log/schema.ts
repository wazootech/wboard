import { EVENT_KINDS, type EventKind } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";

/** MAX_TEXT caps every `detail` string and `why`, so a body cannot hide in metadata. `why` is metadata-visible (#195). */
export const MAX_TEXT = 200;

/** BODY_KEYS name content the log never holds, whatever the kind (#195). They are refused by name for a clear error. */
const BODY_KEYS = ["body", "text", "prompt", "transcript", "summary", "note", "reason"];

/**
 * DETAIL_KEYS is the closed list of `detail` keys each kind may carry. A kind not listed carries none. Each emitting
 * slice adds its kinds here, so a new key is a reviewed change. No key names a login or a token.
 */
export const DETAIL_KEYS: Partial<Record<EventKind, readonly string[]>> = {
  run_claimed: ["adapter"],
  budget_reserved: ["cents", "payer"],
  budget_settled: ["cents", "payer"],
  spend_recorded: ["cents", "payer", "model", "input_tokens", "output_tokens"],
  run_started: ["state"],
  run_waiting_recorded: ["state"],
  run_activity_changed: ["state"],
  run_completed: ["state"],
  run_failed: ["state"],
  run_stopped: ["state"],
  run_lost: ["state"],
  verdict_recorded: ["verdict", "round", "head_sha"],
  gate_decided: ["outcome"],
  merge_recorded: ["merge_sha"],
  message_sent: ["from", "to", "message_kind", "priority"],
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
 * note body, or a free-text reason; a `detail` key outside its kind's list; a string over MAX_TEXT characters; a
 * float; or a person key that is not a profile ID. Heartbeats and usage readings have no kind, so they are refused as
 * unknown kinds. It throws before anything is written.
 */
export function checkDraft(draft: EventDraft): void {
  if (!(EVENT_KINDS as readonly string[]).includes(draft.kind)) throw new Error(`unknown event kind ${draft.kind}`);
  only(draft, DRAFT_KEYS, "the event");
  only(draft.actor, ACTOR_KEYS, "actor");
  only(draft.subject, SUBJECT_KEYS, "subject");
  only(draft.detail, DETAIL_KEYS[draft.kind] ?? [], `${draft.kind} detail`);
  for (const [key, value] of Object.entries(draft.detail)) {
    if (typeof value === "string" && value.length > MAX_TEXT)
      throw new Error(`detail ${key} is over ${MAX_TEXT} characters`);
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error(`detail ${key} is not an integer`);
  }
  for (const id of [draft.actor.profile_id, draft.actor.agent_profile_id])
    if (id !== null && !id.startsWith("prof_"))
      throw new Error("an actor is a profile ID, never a login or account ID");
  if (draft.sensitive) {
    only(draft.sensitive, SENSITIVE_KEYS, "sensitive");
    if ((draft.sensitive.why?.length ?? 0) > MAX_TEXT) throw new Error(`why is over ${MAX_TEXT} characters`);
  }
}
