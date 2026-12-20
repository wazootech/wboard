import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** createWaiverTables makes the seal_waivers table, which is insert-only: triggers refuse an update or a delete. */
export function createWaiverTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS seal_waivers (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, signed_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS seal_waivers_run ON seal_waivers (run_id)");
  for (const op of ["UPDATE", "DELETE"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS seal_waivers_no_${op.toLowerCase()} BEFORE ${op} ON seal_waivers
      BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
}

/** saveWaiver inserts a waiver. There is no update: a later waiver is a new row. */
export function saveWaiver(sql: SpendSql, waiver: SettlementWaiver): void {
  sql.exec(
    "INSERT INTO seal_waivers (id, run_id, signed_at, detail) VALUES (?, ?, ?, ?)",
    waiver.id,
    waiver.runId,
    waiver.signedAt,
    JSON.stringify(waiver),
  );
}

/** loadWaivers reads a run's waivers, oldest first. */
export function loadWaivers(sql: SpendSql, runId: string): SettlementWaiver[] {
  const rows = sql.exec("SELECT detail FROM seal_waivers WHERE run_id = ? ORDER BY rowid", runId).toArray();
  return rows.map((row) => JSON.parse(String(row.detail)) as SettlementWaiver);
}
