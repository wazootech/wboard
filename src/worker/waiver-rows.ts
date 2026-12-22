import { type SettlementWaiver, withoutWhy } from "@/core/seal/waiver.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** createWaiverTables makes the seal_waivers table, which is insert-only: triggers refuse an update or a delete. */
export function createWaiverTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS seal_waivers (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, signed_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS seal_waivers_run ON seal_waivers (run_id)");
  for (const op of ["UPDATE", "DELETE"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS seal_waivers_no_${op.toLowerCase()} BEFORE ${op} ON seal_waivers
      BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  // INSERT OR REPLACE skips a DELETE trigger, so a replacing insert is refused as well.
  sql.exec(`CREATE TRIGGER IF NOT EXISTS seal_waivers_no_replace BEFORE INSERT ON seal_waivers
    WHEN EXISTS (SELECT 1 FROM seal_waivers WHERE id = NEW.id)
    BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
}

/** saveWaiver inserts a waiver without its reason text, which only the event's sensitive fields keep. */
export function saveWaiver(sql: SpendSql, waiver: SettlementWaiver): void {
  sql.exec(
    "INSERT INTO seal_waivers (id, run_id, signed_at, detail) VALUES (?, ?, ?, ?)",
    waiver.id,
    waiver.runId,
    waiver.signedAt,
    JSON.stringify(withoutWhy(waiver)),
  );
}

/** isSettlementOf is true when event `seq` is a `checkpoint_settlement_recorded` of this run. */
export function isSettlementOf(sql: SpendSql, seq: number, runId: string): boolean {
  const kind = "checkpoint_settlement_recorded";
  const rows = sql.exec("SELECT 1 FROM events WHERE seq = ? AND kind = ? AND run_id = ?", seq, kind, runId);
  return rows.toArray().length > 0;
}

/** lastSettlement is the sequence of the run's latest `checkpoint_settlement_recorded` event, or 0 with none. */
export function lastSettlement(sql: SpendSql, runId: string): number {
  const kind = "checkpoint_settlement_recorded";
  const rows = sql.exec("SELECT MAX(seq) AS seq FROM events WHERE kind = ? AND run_id = ?", kind, runId).toArray();
  return Number(rows[0]?.seq ?? 0);
}

/** recordedWhy is the reason a run's waiver was signed with, from its event; undefined once redacted. */
export function recordedWhy(sql: SpendSql, runId: string, waiverId: string): string | undefined {
  const rows = sql.exec(
    `SELECT json_extract(s.fields, '$.why') AS why FROM events e JOIN event_sensitive s ON s.seq = e.seq
     WHERE e.kind = 'verdict_waiver_recorded' AND e.run_id = ? AND json_extract(e.envelope, '$.detail.waiver_id') = ?`,
    runId,
    waiverId,
  );
  const why = rows.toArray()[0]?.why;
  return typeof why === "string" ? why : undefined;
}

/** sealOfRun is true when seal `sealId` was captured for this run. A store with no seals table has none. */
export function sealOfRun(sql: SpendSql, sealId: string, runId: string): boolean {
  const table = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'seals'").toArray();
  if (table.length === 0) return false;
  return sql.exec("SELECT 1 FROM seals WHERE id = ? AND run_id = ?", sealId, runId).toArray().length > 0;
}

/** loadWaivers reads a run's waivers, oldest first. A row that cannot be read is logged and left out. */
export function loadWaivers(sql: SpendSql, runId: string): SettlementWaiver[] {
  const rows = sql.exec("SELECT detail FROM seal_waivers WHERE run_id = ? ORDER BY rowid", runId).toArray();
  return rows.flatMap((row) => {
    try {
      return [JSON.parse(String(row.detail)) as SettlementWaiver];
    } catch {
      console.error(`wboard: a stored waiver of ${runId} cannot be read; it does not count`);
      return [];
    }
  });
}
