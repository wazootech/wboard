import { rollup } from "@/core/seal/rollup.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { cleanVerdict } from "@/core/verdict/clean.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * createVerdictTables makes the verdicts table, which is insert-only: triggers refuse an update or a delete, as on
 * `events`. Columns hold what queries filter on; `detail` holds the record, which has metadata and hashes, never text.
 */
export function createVerdictTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS verdicts (
    id TEXT PRIMARY KEY, content_hash TEXT NOT NULL UNIQUE, work_item TEXT NOT NULL, pull_request TEXT NOT NULL,
    supersedes_id TEXT, recorded_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS verdicts_work_item ON verdicts (work_item, pull_request)");
  sql.exec("CREATE INDEX IF NOT EXISTS verdicts_supersedes ON verdicts (supersedes_id)");
  // INSERT OR REPLACE rewrites a row without firing the delete trigger, so a taken id or hash aborts the insert.
  sql.exec(`CREATE TRIGGER IF NOT EXISTS verdicts_no_replace BEFORE INSERT ON verdicts
    WHEN EXISTS (SELECT 1 FROM verdicts WHERE id = NEW.id OR content_hash = NEW.content_hash)
    BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  for (const op of ["UPDATE", "DELETE"])
    sql.exec(`CREATE TRIGGER IF NOT EXISTS verdicts_no_${op.toLowerCase()} BEFORE ${op} ON verdicts
      BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
}

/** saveVerdict inserts a record. There is no update: a carry or a correction is a new row. */
export function saveVerdict(sql: SpendSql, record: VerdictRecord, contentHash: string): void {
  sql.exec(
    `INSERT INTO verdicts (id, content_hash, work_item, pull_request, supersedes_id, recorded_at, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    record.id,
    contentHash,
    record.workItem,
    record.pullRequest ?? "",
    record.supersedes ?? null,
    record.recordedAt,
    JSON.stringify(cleanVerdict(record)),
  );
}

function parse(rows: Record<string, unknown>[]): VerdictRecord[] {
  return rows.map((row) => JSON.parse(String(row.detail)) as VerdictRecord);
}

/** loadVerdict reads one record by ID. */
export function loadVerdict(sql: SpendSql, id: string): VerdictRecord | undefined {
  return parse(sql.exec("SELECT detail FROM verdicts WHERE id = ?", id).toArray())[0];
}

/** loadForWorkItem reads a work item's records, oldest first. */
export function loadForWorkItem(sql: SpendSql, workItem: string): VerdictRecord[] {
  return parse(sql.exec("SELECT detail FROM verdicts WHERE work_item = ? ORDER BY rowid", workItem).toArray());
}

/** loadAllVerdicts reads every record, oldest first. */
export function loadAllVerdicts(sql: SpendSql): VerdictRecord[] {
  return parse(sql.exec("SELECT detail FROM verdicts ORDER BY rowid").toArray());
}

/** loadSupersededBy reads the record that supersedes this one, the other direction of `supersedes`. */
export function loadSupersededBy(sql: SpendSql, id: string): VerdictRecord | undefined {
  return parse(sql.exec("SELECT detail FROM verdicts WHERE supersedes_id = ?", id).toArray())[0];
}

/** loadLatest reads the record nothing supersedes, for a work item and pull request. */
export function loadLatest(sql: SpendSql, workItem: string, pullRequest: string): VerdictRecord | undefined {
  return parse(
    sql
      .exec(
        `SELECT detail FROM verdicts v WHERE work_item = ? AND pull_request = ?
         AND NOT EXISTS (SELECT 1 FROM verdicts w WHERE w.supersedes_id = v.id) ORDER BY rowid DESC LIMIT 1`,
        workItem,
        pullRequest,
      )
      .toArray(),
  )[0];
}

/** sealSettled is true when the named seal, by its own scopes, is evidence_settled. A missing seal is not settled. */
export function sealSettled(sql: SpendSql, checkpointId: string): boolean {
  const table = sql.exec("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'seals'").toArray();
  if (table.length === 0) return false;
  const row = sql.exec("SELECT detail FROM seals WHERE id = ?", checkpointId).toArray()[0];
  if (!row) return false;
  const seal = JSON.parse(String(row.detail)) as CheckpointSeal;
  // evidence_settled needs every scope ready, which does not depend on the clock.
  return rollup(seal.scopes, { endedAt: 0, now: 0 }) === "evidence_settled";
}

/** recordedSeq is the sequence of a verdict's `verdict_recorded` event, or null when it has none. */
export function recordedSeq(sql: SpendSql, id: string): number | null {
  const row = sql
    .exec(
      `SELECT seq FROM events WHERE kind = 'verdict_recorded' AND json_extract(envelope, '$.subject.verdict_id') = ?
       ORDER BY seq LIMIT 1`,
      id,
    )
    .toArray()[0];
  return row ? Number(row.seq) : null;
}
