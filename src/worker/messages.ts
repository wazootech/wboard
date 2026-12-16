import {
  addressKey,
  type Address,
  canMove,
  FINAL_STATES,
  type MessageDraft,
  type MessageRecord,
  type MessageState,
  OPEN_STATES,
} from "@/core/message.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** MESSAGE_TTL_MS is how long an undelivered message waits when its sender sets no expiry. */
export const MESSAGE_TTL_MS = 7 * 86_400_000;

/** KEEP_FINAL_MS is how long a message is kept after it was acknowledged, failed, or expired. */
export const KEEP_FINAL_MS = 30 * 86_400_000;

/** Sent is the result of a send: the message, and whether this send created it or repeated an earlier one. */
export interface Sent {
  created: boolean;
  message: MessageRecord;
}

/** Move is the result of moving a message: moved, already there, or refused because the move is not allowed. */
export interface Move {
  kind: "moved" | "same" | "illegal";
  message: MessageRecord;
}

const list = (states: readonly MessageState[]) => states.map((state) => `'${state}'`).join(", ");
const UNDELIVERED = "state IN ('queued', 'pushed')";
const URGENT_FIRST = (a: MessageRecord, b: MessageRecord) =>
  Number(b.priority === "urgent") - Number(a.priority === "urgent");

/**
 * MessageStore is the org's message store in its PresenceObject (#102). Messages live in SQL storage, apart from
 * sessions and leases, so they outlive session release and hibernation. Columns hold what queries filter on; `detail`
 * holds the whole record. A sender's idempotency key is unique, so a retried send never makes a second message.
 */
export class MessageStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => `msg_${crypto.randomUUID()}`,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, state TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, detail TEXT NOT NULL, UNIQUE (sender, idempotency_key))`);
    sql.exec("CREATE INDEX IF NOT EXISTS messages_inbox ON messages (recipient, state)");
  }

  private rows(where: string, ...bindings: (string | number)[]): MessageRecord[] {
    const rows = this.sql.exec(`SELECT detail FROM messages WHERE ${where} ORDER BY created_at, id`, ...bindings);
    return rows.toArray().map((row) => JSON.parse(String(row.detail)) as MessageRecord);
  }

  private save(record: MessageRecord): void {
    const { id, from, to, state, idempotencyKey, createdAt, updatedAt, expiresAt } = record;
    const values = [id, addressKey(from), addressKey(to), state, idempotencyKey, createdAt, updatedAt, expiresAt];
    this.sql.exec(
      `INSERT OR REPLACE INTO messages
       (id, sender, recipient, state, idempotency_key, created_at, updated_at, expires_at, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...values,
      JSON.stringify(record),
    );
  }

  /** get returns one message by ID. */
  get(id: string): MessageRecord | undefined {
    return this.rows("id = ?", id)[0];
  }

  /** send queues a message, or returns the one this sender already sent with the same idempotency key. */
  send(draft: MessageDraft): Sent {
    const same = this.rows("sender = ? AND idempotency_key = ?", addressKey(draft.from), draft.idempotencyKey)[0];
    if (same) return { created: false, message: same };
    const now = this.now();
    const id = this.newId();
    const parent = draft.replyTo ? this.get(draft.replyTo) : undefined;
    const message: MessageRecord = {
      ...draft,
      id,
      thread: parent?.thread ?? draft.thread ?? id,
      priority: draft.priority ?? "normal",
      expiresAt: draft.expiresAt ?? now + MESSAGE_TTL_MS,
      state: "queued",
      attempts: 0,
      at: { queued: now },
      createdAt: now,
      updatedAt: now,
    };
    this.save(message);
    return { created: true, message };
  }

  /** inbox returns the messages to any of these addresses, urgent first, then oldest first; open ones unless `all`. */
  inbox(to: Address[], all = false): MessageRecord[] {
    if (to.length === 0) return [];
    const marks = to.map(() => "?").join(", ");
    const states = all ? "" : ` AND state IN (${list(OPEN_STATES)})`;
    return this.rows(`recipient IN (${marks})${states}`, ...to.map(addressKey)).sort(URGENT_FIRST);
  }

  /** all returns every message in the org, oldest first. */
  all(): MessageRecord[] {
    return this.rows("1 = 1");
  }

  /** move takes a message to a new delivery state, or undefined if there is no such message. */
  move(id: string, state: MessageState, reason?: string): Move | undefined {
    const message = this.get(id);
    if (!message) return undefined;
    if (message.state === state) return { kind: "same", message };
    if (!canMove(message.state, state)) return { kind: "illegal", message };
    const now = this.now();
    const next: MessageRecord = {
      ...message,
      state,
      attempts: message.attempts + Number(state === "pushed"),
      at: { ...message.at, [state]: message.at[state] ?? now },
      updatedAt: now,
      ...(reason && { reason }),
    };
    this.save(next);
    return { kind: "moved", message: next };
  }

  /** sweep expires undelivered messages past their expiry and drops final ones older than KEEP_FINAL_MS. */
  sweep(): number {
    const now = this.now();
    const due = this.rows(`${UNDELIVERED} AND expires_at <= ?`, now);
    for (const message of due) this.move(message.id, "expired", "it expired before delivery");
    this.sql.exec(
      `DELETE FROM messages WHERE state IN (${list(FINAL_STATES)}) AND updated_at < ?`,
      now - KEEP_FINAL_MS,
    );
    return due.length;
  }
}
