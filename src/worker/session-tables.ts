import { createDelegationTables } from "@/worker/delegation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** DelegationGuard throws unless the delegation may take a new run on the task. The Durable Object wires it to the delegation store. */
export type DelegationGuard = (delegation: string, task: string) => void;

/**
 * createSessionTables makes the sessions table, migrates one from before delegations, and installs the orphan trigger
 * (#265). Existing rows are grandfathered once: `legacy = 1`, no delegation invented, since retrofitted provenance does
 * not count. The migration is gated on the missing column, so it runs once and never marks a new run legacy.
 */
export function createSessionTables(sql: SpendSql): void {
  createDelegationTables(sql); // the trigger names this table, so it must exist first
  sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, task TEXT NOT NULL, user_id INTEGER NOT NULL, state TEXT NOT NULL,
    intent_key TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, detail TEXT NOT NULL,
    delegation TEXT, legacy INTEGER NOT NULL DEFAULT 0, profile TEXT)`);
  const columns = sql.exec("PRAGMA table_info(sessions)").toArray();
  if (!columns.some((column) => column.name === "legacy")) {
    sql.exec("ALTER TABLE sessions ADD COLUMN delegation TEXT");
    sql.exec("ALTER TABLE sessions ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0");
    sql.exec("ALTER TABLE sessions ADD COLUMN profile TEXT");
    sql.exec("UPDATE sessions SET legacy = 1");
  }
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_task ON sessions (task, state)");
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_native ON sessions (json_extract(detail, '$.nativeId'))");
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_delegation ON sessions (delegation)");
  sql.exec(`CREATE TRIGGER IF NOT EXISTS sessions_orphan BEFORE INSERT ON sessions
    WHEN NEW.legacy = 0 AND (NEW.delegation IS NULL
      OR NOT EXISTS (SELECT 1 FROM delegations WHERE id = NEW.delegation))
    BEGIN SELECT RAISE(ABORT, 'orphan run'); END`);
}
