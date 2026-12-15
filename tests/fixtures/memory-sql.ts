import { Database } from "bun:sqlite";
import type { SpendSql } from "@/worker/spend.ts";

/** memorySql runs a store on an in-memory SQLite database, as a Durable Object's SQL storage would. */
export function memorySql(): SpendSql {
  const db = new Database(":memory:");
  return {
    exec: (query, ...bindings) => {
      const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
}
