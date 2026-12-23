import type { PermissionBits } from "@/core/delegation/types.ts";
import { readRun } from "@/core/run-read.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { followedRepository, keepRunRepository } from "@/worker/repository-runs.ts";
import { identityOfAccount } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { createDelegationTables } from "@/worker/delegation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** readRuns reads the runs a filter selects, oldest first. A row from before delegations reads as `legacy`. */
export function readRuns(sql: SpendSql, where: string, bindings: (string | number)[]): RunRecord[] {
  const rows = sql.exec(`SELECT detail, legacy FROM sessions WHERE ${where} ORDER BY started_at, rowid`, ...bindings);
  return rows.toArray().map((row) => {
    const record = readRun(JSON.parse(String(row.detail)));
    return row.legacy === 1 ? { ...record, legacy: true } : record;
  });
}

/** stamped is a new run with its pilot's identity, found by account, when they have a profile here (#250). */
export function stamped(record: RunRecord, accounts: VaultStorage | undefined): RunRecord {
  const identity = accounts && identityOfAccount(accounts, record.userId);
  return identity ? { ...record, identity } : record;
}

/**
 * saveRun inserts a run or updates it. An update is an UPDATE, never a REPLACE: a REPLACE fires the insert
 * trigger and would block ending a run under a retracted delegation.
 */
export function saveRun(sql: SpendSql, record: RunRecord, insert: boolean, repo?: RepoId): void {
  const { id, task, userId, state, intentKey, startedAt } = record;
  const detail = JSON.stringify(record);
  if (insert) {
    const extra = [record.delegation ?? null, 0, record.profile ?? null];
    const columns = "id, task, user_id, state, intent_key, started_at, detail, delegation, legacy, profile";
    const values = [id, task, userId, state, intentKey, startedAt, detail, ...extra];
    sql.exec(`INSERT INTO sessions (${columns}) VALUES (${values.map(() => "?").join(", ")})`, ...values);
    // Kept with the run itself, so a second Start never sees the run without its repository (#250).
    const own = repo && { repo, askedName: task.split("#")[0] as string, at: startedAt };
    const kept = own || followedRepository(sql, record);
    if (kept) keepRunRepository(sql, id, kept);
  } else {
    const set = "task = ?, user_id = ?, state = ?, intent_key = ?, started_at = ?, detail = ?";
    sql.exec(`UPDATE sessions SET ${set} WHERE id = ?`, task, userId, state, intentKey, startedAt, detail, id);
  }
}

/** DelegationGuard throws unless the delegation may take a new run on the task, and returns its effective bits. The Durable Object wires it to the delegation store. */
export type DelegationGuard = (delegation: string, task: string) => PermissionBits | undefined;

/**
 * createRunTables makes the sessions table, migrates one from before delegations, and installs the orphan trigger
 * (#265). Existing rows are grandfathered once: `legacy = 1`, no delegation invented, since retrofitted provenance does
 * not count. Each column is added only if missing (Durable Object SQLite has no `PRAGMA user_version`), so the migration runs once and never marks a new run legacy.
 */
export function createRunTables(sql: SpendSql): void {
  createDelegationTables(sql); // the trigger names this table, so it must exist first
  sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, task TEXT NOT NULL, user_id INTEGER NOT NULL, state TEXT NOT NULL,
    intent_key TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, detail TEXT NOT NULL,
    delegation TEXT, legacy INTEGER NOT NULL DEFAULT 0, profile TEXT)`);
  const columns = sql.exec("PRAGMA table_info(sessions)").toArray();
  const has = (name: string) => columns.some((column) => column.name === name);
  if (!has("delegation")) sql.exec("ALTER TABLE sessions ADD COLUMN delegation TEXT");
  if (!has("profile")) sql.exec("ALTER TABLE sessions ADD COLUMN profile TEXT");
  // Added last, defaulting to 1, so every existing row is marked by the statement that adds the column. A run that
  // stopped between statements leaves `legacy` missing, and the next start finishes the job.
  if (!has("legacy")) sql.exec("ALTER TABLE sessions ADD COLUMN legacy INTEGER NOT NULL DEFAULT 1");
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_task ON sessions (task, state)");
  // A lookup across a repository's names reads by item number alone (#250).
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_item ON sessions (substr(task, instr(task, '#')))");
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_native ON sessions (json_extract(detail, '$.nativeId'))");
  sql.exec("CREATE INDEX IF NOT EXISTS sessions_delegation ON sessions (delegation)");
  sql.exec(`CREATE TRIGGER IF NOT EXISTS sessions_orphan BEFORE INSERT ON sessions
    WHEN NEW.legacy = 0 AND (NEW.delegation IS NULL
      OR NOT EXISTS (SELECT 1 FROM delegations WHERE id = NEW.delegation))
    BEGIN SELECT RAISE(ABORT, 'orphan run'); END`);
}
