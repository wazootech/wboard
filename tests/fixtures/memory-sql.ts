import { Database } from "bun:sqlite";
import type { LogSql } from "@/worker/event-log.ts";

/**
 * memorySql runs a store on an in-memory SQLite database, as a Durable Object's SQL storage would. Pass a database to
 * reopen it, as a restarted object does.
 */
export function memorySql(db: Database = new Database(":memory:")): LogSql & { db: Database } {
  return {
    db,
    // Like a Durable Object's exec, this runs the statement at once, not when its rows are read.
    exec: (query, ...bindings) => {
      const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
    transactionSync: (work) => db.transaction(work)(),
    databaseSize: 4096,
  };
}
