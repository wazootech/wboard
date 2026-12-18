import type { SpendSql } from "@/worker/spend.ts";
import { createSessionTables } from "@/worker/session-tables.ts";

/**
 * OrphanObject is a bare SQLite Durable Object for worker_smoke.ts. It creates the sessions tables and then inserts
 * raw rows, so the orphan trigger (#265) is fired by Workers SQLite itself and not by any store check.
 */
export class OrphanObject {
  constructor(private readonly ctx: { storage: { sql: SpendSql } }) {}

  /** fetch inserts one run row: `?delegation=<id>` names its delegation, none leaves it null. Answers the SQL error. */
  fetch(request: Request): Response {
    const sql = this.ctx.storage.sql;
    createSessionTables(sql);
    const delegation = new URL(request.url).searchParams.get("delegation");
    const insert = `INSERT INTO sessions (id, task, user_id, state, intent_key, started_at, detail, delegation, legacy)
      VALUES ('r', 't', 1, 'starting', 'k', 1, '{}', ?, 0)`;
    try {
      sql.exec(insert, delegation);
      return new Response("inserted");
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), { status: 500 });
    }
  }
}

export default { fetch: () => new Response("orphan") };
