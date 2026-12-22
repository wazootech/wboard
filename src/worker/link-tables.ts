import type { SpendSql } from "@/worker/spend.ts";

/** LINKS_TABLE holds the approved links (#250). */
export const LINKS_TABLE = "repository_links";

/**
 * createLinkTables makes the side table of approved links. It is a new one only, so an older Worker runs on the same
 * database after a rollback. A link is never deleted or rewritten: it is only marked withdrawn, once.
 */
export function createLinkTables(sql: SpendSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS ${LINKS_TABLE} (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, instance TEXT NOT NULL, name TEXT NOT NULL, repo_id TEXT NOT NULL,
    from_at INTEGER NOT NULL, to_at INTEGER NOT NULL, rows TEXT NOT NULL, flags TEXT NOT NULL,
    approved_by INTEGER NOT NULL, approved_login TEXT NOT NULL, approved_at INTEGER NOT NULL, digest TEXT NOT NULL,
    withdrawn_by INTEGER, withdrawn_login TEXT, withdrawn_at INTEGER)`);
  sql.exec(`CREATE TRIGGER IF NOT EXISTS ${LINKS_TABLE}_no_delete BEFORE DELETE ON ${LINKS_TABLE}
    BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
  const fixed = "kind, instance, name, repo_id, from_at, to_at, rows, flags, approved_by, approved_at, digest";
  sql.exec(`CREATE TRIGGER IF NOT EXISTS ${LINKS_TABLE}_no_rewrite BEFORE UPDATE OF ${fixed} ON ${LINKS_TABLE}
    BEGIN SELECT RAISE(ABORT, 'append-only'); END`);
}
