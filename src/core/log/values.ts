import { ACTOR_KINDS, FAILURE_REASONS, TERMINAL_CODES } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";

/** MAX_TEXT caps every string the envelope or sensitive fields hold, so a body cannot hide in metadata. `why` is metadata-visible (#195). */
export const MAX_TEXT = 200;

/** BODY_KEYS name content the log never holds, whatever the kind (#195). They are refused by name for a clear error. */
export const BODY_KEYS = ["body", "text", "prompt", "transcript", "summary", "note", "reason"];

/** MAX_LABELS and MAX_HASHES bound how many entries a draft carries, so many small strings cannot add up to a body. */
const MAX_LABELS = 32;
const MAX_HASHES = 8;

/** PROFILE is the shape of a profile ID, which is how the log names a person. */
export const PROFILE = /^prof_[0-9a-f-]{36}$/;
const RUN = /^ws_[0-9a-zA-Z_-]+$/;
const HEX = /^[0-9a-f]{64}$/;

/** text requires a string of at most MAX_TEXT characters, or null when `nullable`. */
export function text(value: unknown, what: string, nullable = true): void {
  if (value === null && nullable) return;
  if (typeof value !== "string") throw new Error(`${what} is not a string`);
  if (value.length > MAX_TEXT) throw new Error(`${what} is over ${MAX_TEXT} characters`);
}

function integer(value: unknown, what: string, nullable = false): void {
  if (value === null && nullable) return;
  if (!Number.isSafeInteger(value)) throw new Error(`${what} is not an integer`);
}

function oneOf(value: unknown, list: readonly string[], what: string, nullable = false): void {
  if (value === null && nullable) return;
  if (typeof value !== "string" || !list.includes(value)) throw new Error(`${what} is not on its list`);
}

function ref(value: unknown, patterns: RegExp[], what: string): void {
  text(value, what, false);
  if (typeof value !== "string" || !patterns.some((pattern) => pattern.test(value)))
    throw new Error(`${what} is not a profile or session ID`);
}

/** DETAIL_REFS names the `detail` keys that hold a person or payer, which are checked by shape, never taken as free text. */
const DETAIL_REFS: Record<string, (value: unknown, what: string) => void> = {
  from: (value, what) => ref(value, [PROFILE, RUN], what),
  to: (value, what) => ref(value, [PROFILE, RUN], what),
  member: (value, what) => ref(value, [PROFILE], what),
  delegator: (value, what) => ref(value, [PROFILE], what),
  waived_by: (value, what) => ref(value, [PROFILE], what),
  payer: (value, what) => oneOf(value, ["org", "personal"], what),
  billing: (value, what) => oneOf(value, ["api_key", "unknown"], what),
};

function checkDetail(detail: EventDraft["detail"]): void {
  for (const [key, value] of Object.entries(detail)) {
    const what = `detail ${key}`;
    if (DETAIL_REFS[key]) DETAIL_REFS[key](value, what);
    else if (typeof value === "string") text(value, what);
    else if (typeof value === "number") integer(value, what);
    else if (typeof value !== "boolean" && value !== null) throw new Error(`${what} is not a scalar`);
  }
}

function checkHashes(hashes: EventDraft["content_hashes"]): void {
  if (!Array.isArray(hashes)) throw new Error("content_hashes is not a list");
  if (hashes.length > MAX_HASHES) throw new Error(`content_hashes holds more than ${MAX_HASHES} entries`);
  for (const entry of hashes) {
    if (typeof entry !== "object" || entry === null || Object.keys(entry).sort().join() !== "alg,field,hex")
      throw new Error("a content hash holds field, alg, and hex only");
    if (entry.field !== "message_body" || entry.alg !== "hmac-sha256")
      throw new Error("a content hash names a message body's HMAC-SHA-256");
    if (typeof entry.hex !== "string" || !HEX.test(entry.hex)) throw new Error("a content hash is 64 hex digits");
  }
}

function checkLabels(labels: object): void {
  const entries = Object.entries(labels);
  if (entries.length > MAX_LABELS) throw new Error(`labels holds more than ${MAX_LABELS} entries`);
  for (const [name, label] of entries) {
    text(name, "label name", false);
    if (BODY_KEYS.includes(name) || name === "token")
      throw new Error(`an event never holds a ${name} (in a label name)`);
    text(label, `label ${name}`, false);
  }
}

function checkSensitive(sensitive: NonNullable<EventDraft["sensitive"]>): void {
  for (const [key, value] of Object.entries(sensitive)) {
    if (key !== "labels") text(value, `sensitive ${key}`, false);
    else if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error("labels is not a map");
    else checkLabels(value);
  }
}

/** checkValues checks what the key lists cannot: every value's type, size, and shape. */
export function checkValues(draft: EventDraft): void {
  oneOf(draft.actor.kind, ACTOR_KINDS, "actor kind");
  for (const id of [draft.actor.profile_id, draft.actor.agent_profile_id])
    if (id !== null) ref(id, [PROFILE], "an actor (never a login or account ID)");
  for (const [key, value] of Object.entries(draft.subject))
    if (key === "supersedes_seq") integer(value, key, true);
    else text(value, `subject ${key}`);
  oneOf(draft.terminal_code, TERMINAL_CODES, "terminal_code", true);
  oneOf(draft.failure_reason, FAILURE_REASONS, "failure_reason", true);
  text(draft.activity, "activity");
  text(draft.definition_hash, "definition_hash");
  integer(draft.observed_at, "observed_at");
  checkDetail(draft.detail);
  checkHashes(draft.content_hashes);
  if (draft.sensitive) checkSensitive(draft.sensitive);
}
