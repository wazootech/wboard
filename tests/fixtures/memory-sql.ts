import { Database } from "bun:sqlite";
import { createDelegationTables } from "@/worker/delegation-rows.ts";
import type { LogSql } from "@/worker/event-log.ts";

/** SEEDED is a delegation row every new in-memory database holds, so a test run can sit under one (#265). */
export const SEEDED = "dlg_seeded";

/**
 * memorySql runs a store on an in-memory SQLite database, as a Durable Object's SQL storage would. Pass a database to
 * reopen it, as a restarted object does. A new database holds the `SEEDED` delegation row, with no terms, for tests of
 * stores that only need a run's delegation to exist.
 */
export function memorySql(db?: Database): LogSql & { db: Database } {
  const fresh = !db;
  const database = db ?? new Database(":memory:");
  const sql: LogSql & { db: Database } = {
    db: database,
    // Like a Durable Object's exec, this runs the statement at once, not when its rows are read.
    exec: (query, ...bindings) => {
      const rows = database.query(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
    transactionSync: (work) => database.transaction(work)(),
    databaseSize: 4096,
  };
  if (fresh) {
    createDelegationTables(sql);
    sql.exec(
      `INSERT INTO delegations (id, work_item, status, delegator, expires_at, detail)
       VALUES (?, 'seeded', 'granted', 'seeded', 0, '{}')`,
      SEEDED,
    );
  }
  return sql;
}
