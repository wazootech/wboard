import { eventHash, genesisHash, newSalt, sensitiveDigest } from "@/core/log/hash.ts";
import { EVENT_SCHEMA_VERSION } from "@/core/log/enums.ts";
import { checkDraft } from "@/core/log/schema.ts";
import { createEventTables } from "@/worker/event-tables.ts";
import type { EventDraft, LogEvent, SensitiveFields } from "@/core/log/types.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** LogSql is a Durable Object's SQL storage with its transaction seam, so a store can append in the transaction of its own write. */
export interface LogSql extends SpendSql {
  /** transactionSync runs `work` in one transaction, and rolls it back if `work` throws. */
  transactionSync<T>(work: () => T): T;
  readonly databaseSize: number;
}

/** EventStats is what the stats route reports, so growth shows before a free-plan limit does (#195). */
export interface EventStats {
  count: number;
  last24h: number;
  databaseSize: number;
}

const DAY_MS = 86_400_000;
/** MAX_RANGE caps one read, so a negative or huge limit cannot return the whole log. */
const MAX_RANGE = 1000;

/** durableLogSql adapts a Durable Object's storage to LogSql. */
export function durableLogSql(storage: {
  sql: SpendSql & { readonly databaseSize: number };
  transactionSync<T>(work: () => T): T;
}): LogSql {
  return {
    exec: (query, ...bindings) => storage.sql.exec(query, ...bindings),
    transactionSync: (work) => storage.transactionSync(work),
    get databaseSize() {
      return storage.sql.databaseSize;
    },
  };
}

/**
 * EventLog is the org's append-only, hash-chained log in its PresenceObject (#195). It has no update or delete: the
 * triggers refuse both at the database, and a test finds neither statement in `src/`. It never refuses an append to
 * stay under a limit; the stats show growth instead.
 */
export class EventLog {
  /** `org` is read at each append, not at construction: an object woken by an alarm has not yet seen a routed request. */
  constructor(
    private readonly sql: LogSql,
    private readonly org: () => string,
    private readonly now: () => number = Date.now,
  ) {
    createEventTables(sql);
  }

  /** transactionSync runs `work` in one transaction, so a store's own write and its append commit or roll back together. */
  transactionSync<T>(work: () => T): T {
    return this.sql.transactionSync(work);
  }

  /**
   * append checks the draft, then in one transaction reads the tail, sets the next sequence, chains and hashes, and
   * inserts. Called inside the transaction of the state write it records, a throw here rolls that write back.
   */
  append(draft: EventDraft): LogEvent {
    checkDraft(draft);
    if (!this.org()) throw new Error("the event log does not know its org");
    return this.sql.transactionSync(() => {
      this.segment(draft);
      return this.insert(draft);
    });
  }

  /**
   * segment writes `run_segment_started` before a run's event when other events came after its last one, naming the
   * range it did not write (#195), so a reader of one run never mistakes its events for the whole stretch.
   */
  private segment(draft: EventDraft): void {
    const run = draft.subject.run_id;
    if (run === null) return;
    const mine = this.sql.exec("SELECT MAX(seq) AS n FROM events WHERE run_id = ?", run).toArray()[0]?.n;
    const tail = this.sql.exec("SELECT MAX(seq) AS n FROM events").toArray()[0]?.n;
    if (mine === null || mine === undefined || Number(mine) >= Number(tail)) return;
    // Built from scratch: a marker never inherits the triggering event's terminal code, failure reason, or activity.
    const { work_item, run_id } = draft.subject;
    const none = { attempt_id: null, delegation_id: null, message_id: null, verdict_id: null, checkpoint_id: null };
    const marker: EventDraft = {
      kind: "run_segment_started",
      actor: { kind: "system", profile_id: null, agent_profile_id: null },
      subject: { work_item, run_id, ...none, target_run_id: null, supersedes_seq: null },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: draft.observed_at,
      detail: { from_seq: Number(mine) + 1, to_seq: Number(tail) },
      content_hashes: [],
      sensitive: null,
    };
    checkDraft(marker);
    this.insert(marker);
  }

  private insert(draft: EventDraft): LogEvent {
    const org = this.org();
    const tail = this.sql.exec("SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1").toArray()[0];
    const seq = tail ? Number(tail.seq) + 1 : 1;
    const run = draft.subject.run_id;
    const last =
      run === null ? [] : this.sql.exec("SELECT MAX(run_seq) AS n FROM events WHERE run_id = ?", run).toArray();
    const salt = draft.sensitive ? newSalt() : null;
    const event: LogEvent = {
      ...draft,
      schema_version: EVENT_SCHEMA_VERSION,
      org,
      seq,
      id: `evt_${seq}`,
      run_seq: run === null ? null : Number(last[0]?.n ?? 0) + 1,
      recorded_at: this.now(),
      sensitive_digest: salt && draft.sensitive ? sensitiveDigest(salt, draft.sensitive) : null,
      prev_hash: tail ? String(tail.event_hash) : genesisHash(org),
      event_hash: "",
    };
    event.event_hash = eventHash(event);
    const { sensitive, ...envelope } = event;
    this.sql.exec(
      "INSERT INTO events (seq, kind, run_id, run_seq, work_item, recorded_at, prev_hash, event_hash, envelope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      seq,
      event.kind,
      run,
      event.run_seq,
      event.subject.work_item,
      event.recorded_at,
      event.prev_hash,
      event.event_hash,
      JSON.stringify(envelope),
    );
    if (salt && sensitive)
      this.sql.exec(
        "INSERT INTO event_sensitive (seq, salt, fields) VALUES (?, ?, ?)",
        seq,
        salt,
        JSON.stringify(sensitive),
      );
    return event;
  }

  /** range reads up to `limit` (1 to 1000) events after sequence `after`, with their sensitive fields joined in. */
  range(after: number, limit: number): LogEvent[] {
    const rows = this.sql
      .exec(
        `SELECT e.envelope, s.fields FROM events e LEFT JOIN event_sensitive s ON s.seq = e.seq
         WHERE e.seq > ? ORDER BY e.seq LIMIT ?`,
        after,
        Math.min(Math.max(1, Math.floor(limit)), MAX_RANGE),
      )
      .toArray();
    return rows.map((row) => ({
      ...(JSON.parse(String(row.envelope)) as Omit<LogEvent, "sensitive">),
      sensitive: row.fields === null ? null : (JSON.parse(String(row.fields)) as SensitiveFields),
    }));
  }

  /** stats counts the events, those recorded in the last 24 hours, and the database's size in bytes. */
  stats(): EventStats {
    const since = this.now() - DAY_MS;
    // The sequence has no gaps, so the tail is the count; the recorded_at index bounds the last day's count to its rows.
    const tail = this.sql.exec("SELECT MAX(seq) AS n FROM events").toArray()[0];
    const recent = this.sql.exec("SELECT COUNT(*) AS n FROM events WHERE recorded_at >= ?", since).toArray()[0];
    return { count: Number(tail?.n ?? 0), last24h: Number(recent?.n ?? 0), databaseSize: this.sql.databaseSize };
  }
}
