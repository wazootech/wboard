import type { SpendSql } from "@/worker/spend.ts";

/**
 * createEventTables makes the log's tables, index, and triggers. The triggers refuse an update, a delete, and an insert
 * over an existing sequence (which `INSERT OR REPLACE` would otherwise rewrite without firing a delete trigger).
 */
export function createEventTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, run_id TEXT, run_seq INTEGER, work_item TEXT,
    recorded_at INTEGER NOT NULL, prev_hash TEXT NOT NULL, event_hash TEXT NOT NULL, envelope TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS events_run ON events (run_id, run_seq)");
  sql.exec("CREATE INDEX IF NOT EXISTS events_time ON events (recorded_at)");
  sql.exec("CREATE INDEX IF NOT EXISTS events_kind ON events (kind, seq)");
  for (const op of ["update", "delete"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS events_no_${op} BEFORE ${op.toUpperCase()} ON events
      BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  sql.exec(`CREATE TRIGGER IF NOT EXISTS events_no_replace BEFORE INSERT ON events
    WHEN EXISTS (SELECT 1 FROM events WHERE seq = NEW.seq) BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  sql.exec(
    "CREATE TABLE IF NOT EXISTS event_sensitive (seq INTEGER PRIMARY KEY, salt TEXT NOT NULL, fields TEXT NOT NULL)",
  );
}
