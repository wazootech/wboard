import type { EventDraft, LogEvent, SensitiveFields } from "@/core/log/types.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** REDACTED is what a redacted value reads as on every path: the read, the export, and operator tooling. */
export const REDACTED = "[redacted]";

/** REDACTION_CATEGORIES is the metadata-safe reasons a tombstone may give. It is never free text (#195). */
export const REDACTION_CATEGORIES = ["privacy", "secret", "legal", "error"] as const;

/** RedactionCategory is one of REDACTION_CATEGORIES. */
export type RedactionCategory = (typeof REDACTION_CATEGORIES)[number];

/** placeholder is the sensitive fields of a redacted event: each field the tombstone names reads as REDACTED. */
export function placeholder(log: EventLog, seq: number): SensitiveFields {
  const row = log.sql
    .exec(
      `SELECT json_extract(envelope, '$.detail.fields') AS fields FROM events
       WHERE kind = 'redaction_tombstone_recorded' AND json_extract(envelope, '$.subject.supersedes_seq') = ? LIMIT 1`,
      seq,
    )
    .toArray()[0];
  const out: SensitiveFields = {};
  for (const name of String(row?.fields ?? "").split(",")) {
    if (name === "labels") out.labels = { redacted: REDACTED };
    else if (name === "why" || name === "decision" || name === "result" || name === "evidence") out[name] = REDACTED;
  }
  return out;
}

/**
 * joinSensitive builds an event from its stored envelope and sensitive row. A digest with no stored fields is a
 * redacted event: it reads as placeholders, never as missing.
 */
export function joinSensitive(log: EventLog, row: Record<string, unknown>): LogEvent {
  const envelope = JSON.parse(String(row.envelope)) as Omit<LogEvent, "sensitive">;
  let sensitive: SensitiveFields | null = null;
  if (row.fields !== null) sensitive = JSON.parse(String(row.fields)) as SensitiveFields;
  else if (envelope.sensitive_digest !== null) sensitive = placeholder(log, Number(row.seq));
  return { ...envelope, sensitive };
}

function tombstone(seq: number, by: string, fields: string, category: string, now: number): EventDraft {
  return {
    kind: "redaction_tombstone_recorded",
    actor: { kind: "human", profile_id: by, agent_profile_id: null },
    subject: {
      work_item: null,
      run_id: null,
      attempt_id: null,
      delegation_id: null,
      message_id: null,
      verdict_id: null,
      checkpoint_id: null,
      target_run_id: null,
      supersedes_seq: seq,
    },
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: now,
    detail: { fields, category },
    content_hashes: [],
    sensitive: null,
  };
}

/**
 * redact appends a tombstone for event `seq`, then deletes its row from `event_sensitive`, in one transaction. The
 * `events` row never changes, so the chain and the sensitive digest still verify. It returns the tombstone, or
 * undefined when the event has no live sensitive fields (unknown, none, or already redacted).
 */
export function redact(
  log: EventLog,
  seq: number,
  by: string,
  category: RedactionCategory,
  now: number,
): LogEvent | undefined {
  if (!(REDACTION_CATEGORIES as readonly string[]).includes(category)) throw new Error("unknown redaction category");
  return log.transactionSync(() => {
    const row = log.sql.exec("SELECT fields FROM event_sensitive WHERE seq = ?", seq).toArray()[0];
    if (!row) return undefined;
    const names = Object.keys(JSON.parse(String(row.fields)) as SensitiveFields).join(",");
    const event = log.append(tombstone(seq, by, names, category, now));
    log.sql.exec("DELETE FROM event_sensitive WHERE seq = ?", seq);
    return event;
  });
}
