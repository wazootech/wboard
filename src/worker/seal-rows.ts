import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * createSealTables makes the seals table, which is insert-only (triggers refuse an update or a delete, as on `events`),
 * and `seal_meta`, which keeps once when the table was first made. Columns hold what queries filter on.
 */
export function createSealTables(sql: SpendSql, now: number): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS seals (
    id TEXT PRIMARY KEY, content_hash TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL, delegation_id TEXT NOT NULL,
    supersedes_seal_id TEXT, captured_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS seals_run ON seals (run_id)");
  sql.exec("CREATE INDEX IF NOT EXISTS seals_supersedes ON seals (supersedes_seal_id)");
  for (const op of ["UPDATE", "DELETE"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS seals_no_${op.toLowerCase()} BEFORE ${op} ON seals
      BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  sql.exec("CREATE TABLE IF NOT EXISTS seal_meta (id INTEGER PRIMARY KEY CHECK (id = 1), since INTEGER NOT NULL)");
  sql.exec("INSERT OR IGNORE INTO seal_meta (id, since) VALUES (1, ?)", now);
}

/** sealsSince is when the seals table was first created. A run that ended before it is pre-release. */
export function sealsSince(sql: SpendSql): number {
  return Number(sql.exec("SELECT since FROM seal_meta WHERE id = 1").toArray()[0]?.since ?? 0);
}

/** saveSeal inserts a seal. There is no update: a recapture is a new row. */
export function saveSeal(sql: SpendSql, seal: CheckpointSeal): void {
  sql.exec(
    `INSERT INTO seals (id, content_hash, run_id, delegation_id, supersedes_seal_id, captured_at, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    seal.id,
    seal.contentHash,
    seal.runId,
    seal.delegationId,
    seal.supersedesSealId,
    seal.capturedAt,
    JSON.stringify(seal),
  );
}

function parse(rows: Record<string, unknown>[]): CheckpointSeal[] {
  return rows.map((row) => JSON.parse(String(row.detail)) as CheckpointSeal);
}

/** loadSeals reads a run's seals, oldest first. */
export function loadSeals(sql: SpendSql, runId: string): CheckpointSeal[] {
  return parse(sql.exec("SELECT detail FROM seals WHERE run_id = ? ORDER BY rowid", runId).toArray());
}

/** loadAllSeals reads every seal, oldest first. */
export function loadAllSeals(sql: SpendSql): CheckpointSeal[] {
  return parse(sql.exec("SELECT detail FROM seals ORDER BY rowid").toArray());
}

/** supersededBy reads the seal that supersedes this one, the other direction of `supersedesSealId`. */
export function supersededBy(sql: SpendSql, id: string): CheckpointSeal | undefined {
  return parse(sql.exec("SELECT detail FROM seals WHERE supersedes_seal_id = ?", id).toArray())[0];
}
