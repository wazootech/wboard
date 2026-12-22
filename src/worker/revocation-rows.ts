import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { WaiverRevocation } from "@/core/seal/revocation.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** createRevocationTable makes the insert-only table of withdrawals, at most one for each waiver. */
export function createRevocationTable(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS seal_waiver_revocations (
    waiver_id TEXT PRIMARY KEY, detail TEXT NOT NULL)`);
  for (const op of ["UPDATE", "DELETE"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS seal_waiver_revocations_no_${op.toLowerCase()}
      BEFORE ${op} ON seal_waiver_revocations BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  // INSERT OR REPLACE skips a DELETE trigger, so a replacing insert is refused as well.
  sql.exec(`CREATE TRIGGER IF NOT EXISTS seal_waiver_revocations_no_replace BEFORE INSERT ON seal_waiver_revocations
    WHEN EXISTS (SELECT 1 FROM seal_waiver_revocations WHERE waiver_id = NEW.waiver_id)
    BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
}

/** saveRevocation inserts a waiver's withdrawal. */
export function saveRevocation(sql: SpendSql, revocation: WaiverRevocation): void {
  const detail = JSON.stringify(revocation);
  sql.exec("INSERT INTO seal_waiver_revocations (waiver_id, detail) VALUES (?, ?)", revocation.waiverId, detail);
}

/** loadRevocation reads what is stored against a waiver, verified or not; an unreadable row reads as an empty one. */
export function loadRevocation(sql: SpendSql, waiverId: string): WaiverRevocation | undefined {
  const rows = sql.exec("SELECT detail FROM seal_waiver_revocations WHERE waiver_id = ?", waiverId).toArray();
  if (!rows[0]) return undefined;
  try {
    return (JSON.parse(String(rows[0].detail)) ?? {}) as WaiverRevocation;
  } catch {
    return {} as WaiverRevocation;
  }
}

/** loggedWithdrawal is true when the event log holds a withdrawal of this waiver, whatever became of its row. */
export function loggedWithdrawal(sql: SpendSql, runId: string, waiverId: string): boolean {
  const rows = sql.exec(
    `SELECT 1 FROM events WHERE kind = 'verdict_waiver_recorded' AND run_id = ?
     AND json_extract(envelope, '$.detail.waiver_id') = ?
     AND json_extract(envelope, '$.detail.waiver_kind') = 'settlement_withdrawn' LIMIT 1`,
    runId,
    waiverId,
  );
  return rows.toArray().length > 0;
}

/** waiverEventSeq is the sequence of the event that recorded a waiver, or null. */
export function waiverEventSeq(sql: SpendSql, runId: string, waiverId: string): number | null {
  const rows = sql.exec(
    `SELECT seq FROM events WHERE kind = 'verdict_waiver_recorded' AND run_id = ?
     AND json_extract(envelope, '$.detail.waiver_id') = ? ORDER BY seq LIMIT 1`,
    runId,
    waiverId,
  );
  const seq = rows.toArray()[0]?.seq;
  return seq === undefined ? null : Number(seq);
}

/**
 * claimsWithdrawn is true for a claim to act that relies on a waiver with a stored withdrawal. The run store drops
 * such a claim in the write itself, so a waiver withdrawn after the gate read it merges nothing.
 */
export function claimsWithdrawn(sql: SpendSql, act: ReviewAction): boolean {
  if (act.stage !== "acting" || !act.waiverId) return false;
  const table = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'seal_waiver_revocations'").toArray();
  return table.length > 0 && loadRevocation(sql, act.waiverId) !== undefined;
}
