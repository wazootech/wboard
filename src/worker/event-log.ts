import { eventHash, genesisHash, newSalt, sensitiveDigest } from "@/core/log/hash.ts";
import { EVENT_SCHEMA_VERSION } from "@/core/log/enums.ts";
import { checkDraft } from "@/core/log/schema.ts";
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
  constructor(
    readonly sql: LogSql,
    private readonly org: string,
    private readonly now: () => number = Date.now,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, run_id TEXT, run_seq INTEGER, work_item TEXT,
      recorded_at INTEGER NOT NULL, prev_hash TEXT NOT NULL, event_hash TEXT NOT NULL, envelope TEXT NOT NULL)`);
    sql.exec("CREATE INDEX IF NOT EXISTS events_run ON events (run_id, run_seq)");
    for (const op of ["update", "delete"])
      sql.exec(`CREATE TRIGGER IF NOT EXISTS events_no_${op} BEFORE ${op.toUpperCase()} ON events
        BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS event_sensitive (seq INTEGER PRIMARY KEY, salt TEXT NOT NULL, fields TEXT NOT NULL)",
    );
  }

  /**
   * append checks the draft, then in one transaction reads the tail, sets the next sequence, chains and hashes, and
   * inserts. Called inside the transaction of the state write it records, a throw here rolls that write back.
   */
  append(draft: EventDraft): LogEvent {
    checkDraft(draft);
    return this.sql.transactionSync(() => {
      const tail = this.sql.exec("SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1").toArray()[0];
      const seq = tail ? Number(tail.seq) + 1 : 1;
      const run = draft.subject.run_id;
      const last =
        run === null ? [] : this.sql.exec("SELECT MAX(run_seq) AS n FROM events WHERE run_id = ?", run).toArray();
      const salt = draft.sensitive ? newSalt() : null;
      const event: LogEvent = {
        ...draft,
        schema_version: EVENT_SCHEMA_VERSION,
        org: this.org,
        seq,
        id: `evt_${seq}`,
        run_seq: run === null ? null : Number(last[0]?.n ?? 0) + 1,
        recorded_at: this.now(),
        sensitive_digest: salt && draft.sensitive ? sensitiveDigest(salt, draft.sensitive) : null,
        prev_hash: tail ? String(tail.event_hash) : genesisHash(this.org),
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
    });
  }

  /** range reads up to `limit` events after sequence `after`, with their sensitive fields joined in. */
  range(after: number, limit: number): LogEvent[] {
    const rows = this.sql
      .exec(
        `SELECT e.envelope, s.fields FROM events e LEFT JOIN event_sensitive s ON s.seq = e.seq
         WHERE e.seq > ? ORDER BY e.seq LIMIT ?`,
        after,
        limit,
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
    const row = this.sql
      .exec("SELECT COUNT(*) AS count, COALESCE(SUM(recorded_at >= ?), 0) AS recent FROM events", since)
      .toArray()[0];
    return { count: Number(row?.count ?? 0), last24h: Number(row?.recent ?? 0), databaseSize: this.sql.databaseSize };
  }
}
