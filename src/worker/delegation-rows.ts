import type { Delegation } from "@/core/delegation/types.ts";
import { recordItemProblem } from "@/core/scm/record-ref.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** createDelegationTables makes the delegations table and its indexes. Columns hold what queries filter on. */
export function createDelegationTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS delegations (
    id TEXT PRIMARY KEY, work_item TEXT NOT NULL, status TEXT NOT NULL, delegator TEXT NOT NULL,
    supersedes TEXT, superseded_by TEXT, expires_at INTEGER NOT NULL, granted_at INTEGER,
    intent_key TEXT UNIQUE, detail TEXT NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS delegations_task ON delegations (work_item, status)");
  sql.exec("CREATE INDEX IF NOT EXISTS delegations_supersedes ON delegations (supersedes)");
}

/** saveDelegation inserts a new row or updates an existing one, with its columns taken from the record. */
export function saveDelegation(sql: SpendSql, d: Delegation, insert = false): void {
  const values = [d.status, d.supersedes ?? null, d.supersededBy ?? null, d.effective.expiresAt.value];
  const at = d.grantedAt ?? null;
  for (const { workItemRef, workItem } of insert ? [d.granted, d.effective] : []) {
    const problem = workItemRef === undefined ? undefined : recordItemProblem(workItemRef, workItem);
    if (problem) throw new Error(`delegation refused: ${problem}`);
  }
  if (insert)
    sql.exec(
      `INSERT INTO delegations (status, supersedes, superseded_by, expires_at, granted_at, id, work_item, delegator, intent_key, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...values,
      at,
      d.id,
      d.granted.workItem,
      d.delegator,
      d.intentKey,
      JSON.stringify(d),
    );
  else
    sql.exec(
      "UPDATE delegations SET status = ?, supersedes = ?, superseded_by = ?, expires_at = ?, granted_at = ?, detail = ? WHERE id = ?",
      ...values,
      at,
      JSON.stringify(d),
      d.id,
    );
}

/** idsForWorkItem lists the IDs of a work item's delegations, oldest first. */
export function idsForWorkItem(sql: SpendSql, workItem: string): string[] {
  return sql
    .exec("SELECT id FROM delegations WHERE work_item = ? ORDER BY rowid", workItem)
    .toArray()
    .map((row) => String(row.id));
}

/** loadDelegation reads a delegation as stored, without the expiry check. */
export function loadDelegation(sql: SpendSql, id: string): Delegation | undefined {
  const row = sql.exec("SELECT detail FROM delegations WHERE id = ?", id).toArray()[0];
  return row ? (JSON.parse(String(row.detail)) as Delegation) : undefined;
}
