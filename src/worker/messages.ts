import {
  addressKey,
  type Address,
  canMove,
  FINAL_STATES,
  type MessageDraft,
  type MessageOwners,
  type MessageRecord,
  type MessageState,
  OPEN_STATES,
  REASON_MAX,
} from "@/core/message.ts";
import { newMessageSalt, type MessageLog, quietMessageLog } from "@/worker/message-events.ts";
import type { Cursor, Move, Sent } from "@/worker/message-store-types.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** MESSAGE_TTL_MS is how long an undelivered message waits when its sender sets no expiry. */
export const MESSAGE_TTL_MS = 7 * 86_400_000;

/** KEEP_FINAL_MS is how long a message is kept after it was acknowledged, failed, or expired. */
export const KEEP_FINAL_MS = 30 * 86_400_000;

export type { Cursor, Move, Sent } from "@/worker/message-store-types.ts";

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
    private readonly log: MessageLog = quietMessageLog,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, state TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, detail TEXT NOT NULL, UNIQUE (sender, idempotency_key))`);
    sql.exec("CREATE INDEX IF NOT EXISTS messages_inbox ON messages (recipient, state)");
    sql.exec("CREATE TABLE IF NOT EXISTS message_salts (id TEXT PRIMARY KEY, salt TEXT NOT NULL)");
  }

  /** salt returns the salt of a message's body hash, kept beside the body and never in a record or the log. */
  salt(id: string): string | undefined {
    const row = this.sql.exec("SELECT salt FROM message_salts WHERE id = ?", id).toArray()[0];
    return row ? String(row.salt) : undefined;
  }

  private rows(where: string, ...bindings: (string | number)[]): MessageRecord[] {
    return this.query(`WHERE ${where} ORDER BY created_at, id`, ...bindings);
  }

  private query(clauses: string, ...bindings: (string | number)[]): MessageRecord[] {
    const rows = this.sql.exec(`SELECT detail FROM messages ${clauses}`, ...bindings);
    return rows.toArray().map((row) => JSON.parse(String(row.detail)) as MessageRecord);
  }

  /**
   * rewrite replaces each message a `WHERE` clause selects with what `change` makes of it, saving only those that
   * changed, and returns how many it saved. It is how adoptMessages moves legacy keys to a profile.
   */
  rewrite(where: string, bindings: (string | number)[], change: (message: MessageRecord) => MessageRecord): number {
    let saved = 0;
    for (const message of this.query(where, ...bindings)) {
      const next = change(message);
      if (JSON.stringify(next) === JSON.stringify(message)) continue;
      this.save(next);
      saved++;
    }
    return saved;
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

  /** sent returns the message `from` already sent with this idempotency key, if any. */
  sent(from: Address, idempotencyKey: string): MessageRecord | undefined {
    return this.rows("sender = ? AND idempotency_key = ?", addressKey(from), idempotencyKey)[0];
  }

  /**
   * send queues a message stamped with its owners, or returns the one this sender already sent with the same
   * idempotency key, as first stamped. A message sent without owners shows its body to no one on the board.
   */
  send(draft: MessageDraft, owners?: MessageOwners): Sent {
    const same = this.sent(draft.from, draft.idempotencyKey);
    if (same) return { created: false, message: same };
    const now = this.now();
    const id = this.newId();
    const parent = draft.replyTo ? this.get(draft.replyTo) : undefined;
    // Only `owners` stamps owners: a draft that carries its own is ignored.
    const { owners: _claimed, ...fields } = draft as MessageDraft & { owners?: unknown };
    const message: MessageRecord = {
      ...fields,
      id,
      thread: parent?.thread ?? draft.thread ?? id,
      priority: draft.priority ?? "normal",
      expiresAt: draft.expiresAt ?? now + MESSAGE_TTL_MS,
      state: "queued",
      attempts: 0,
      at: { queued: now },
      createdAt: now,
      updatedAt: now,
      ...(owners && { owners }),
    };
    const salt = newMessageSalt();
    this.log.atomically(() => {
      this.save(message);
      this.sql.exec("INSERT INTO message_salts (id, salt) VALUES (?, ?)", id, salt);
      this.log.sent(message, salt);
    });
    return { created: true, message };
  }

  /** inbox returns the messages to any of these addresses, urgent first, then oldest first; open ones unless `all`. */
  inbox(to: Address[], all = false): MessageRecord[] {
    if (to.length === 0) return [];
    const marks = to.map(() => "?").join(", ");
    const states = all ? "" : ` AND state IN (${list(OPEN_STATES)})`;
    return this.rows(`recipient IN (${marks})${states}`, ...to.map(addressKey)).sort(URGENT_FIRST);
  }

  /** page returns up to `size` of the org's messages, newest first, starting after `after` when it is given. */
  page(size: number, after?: Cursor): MessageRecord[] {
    const order = "ORDER BY created_at DESC, id DESC LIMIT ?";
    if (!after) return this.query(order, size);
    const where = "WHERE created_at < ? OR (created_at = ? AND id < ?)";
    return this.query(`${where} ${order}`, after.createdAt, after.createdAt, after.id, size);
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
      ...(reason && { reason: reason.slice(0, REASON_MAX) }),
    };
    this.log.atomically(() => {
      this.save(next);
      if (state === "acknowledged") this.log.acknowledged(next);
    });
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
    this.sql.exec("DELETE FROM message_salts WHERE id NOT IN (SELECT id FROM messages)");
    return due.length;
  }
}
