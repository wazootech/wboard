import type { SpendSql } from "@/worker/spend.ts";

/**
 * createRepositoryTables makes the registry's tables (#250). They are new ones only, so an older Worker runs on the
 * same database after a rollback.
 */
export function createRepositoryTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, provider_created_at INTEGER)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS repository_runs (
    run_id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, asked_name TEXT NOT NULL, at INTEGER NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS repository_bindings (
    kind TEXT NOT NULL, instance TEXT NOT NULL, binding_id TEXT NOT NULL, repo_id TEXT NOT NULL,
    bound_at INTEGER NOT NULL, PRIMARY KEY (kind, instance, binding_id))`);
  sql.exec(`CREATE TABLE IF NOT EXISTS repository_names (
    seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, instance TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
    repo_id TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL)`);
  sql.exec("CREATE INDEX IF NOT EXISTS repository_runs_repo ON repository_runs (repo_id)");
  sql.exec("CREATE INDEX IF NOT EXISTS repository_names_key ON repository_names (kind, instance, name_key)");
  sql.exec("CREATE INDEX IF NOT EXISTS repository_names_repo ON repository_names (repo_id)");
}
