import { belongs, type Meant, onlyOf } from "@/core/scm/belongs.ts";
import { bareReference } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { storedLinks } from "@/worker/link-store.ts";
import { resolveRecord, resolveRepository } from "@/worker/repository-resolve.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** ItemTable is a table whose rows are looked up by work item through idsOfItem. */
export type ItemTable = "sessions" | "delegations";

const SHAPES = {
  sessions: { item: "task", at: "started_at", runs: "SELECT repo_id FROM repository_runs WHERE run_id = ?" },
  delegations: {
    item: "work_item",
    at: "COALESCE(granted_at, json_extract(detail, '$.draftedAt'))",
    runs: `SELECT r.repo_id FROM sessions s JOIN repository_runs r ON r.run_id = s.id WHERE s.delegation = ?`,
  },
};

const has = (sql: SpendSql, table: string) =>
  sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;

/** runRepos are the repositories the registry rows of a record's runs name. */
function runRepos(sql: SpendSql, table: ItemTable, id: string): RepoId[] {
  if (!has(sql, "sessions")) return [];
  return sql
    .exec(SHAPES[table].runs, id)
    .toArray()
    .map((row) => row.repo_id as RepoId);
}

/** Meaning is what the asker knows of which repository it means. */
export interface Meaning {
  /** repo is the repository the Worker just read for the work item. */
  repo?: RepoId;
  /** delegation is the delegation asking, whose own runs say which repository is meant. */
  delegation?: string;
}

/**
 * idsOfItem lists the IDs of the rows of a work item, oldest first, rows stored under its repository's earlier names
 * included (#250). The repository meant is the one `meant` gives, or else the reference's name says. It only reads. With
 * nothing in the registry it is the rows of the exact reference.
 */
export function idsOfItem(sql: SpendSql, table: ItemTable, task: string, { repo, delegation }: Meaning = {}): string[] {
  const { item, at } = SHAPES[table];
  const select = `SELECT rowid AS n, id, ${item} AS item, ${at} AS at FROM ${table} WHERE`;
  const asked = bareReference(task);
  if (!asked || !has(sql, "repository_runs")) {
    const exact = sql.exec(`${select} ${item} = ? ORDER BY rowid`, task).toArray();
    return exact.map((row) => String(row.id));
  }
  const links = storedLinks(sql);
  const label = { provider: asked.provider, name: asked.name, at: Date.now() };
  const own = repo ?? onlyOf(delegation ? runRepos(sql, "delegations", delegation) : []);
  const wanted: Meant = { label, repo: own === "none" ? resolveRepository(sql, label) : own };
  const found = sql.exec(`${select} ${item} LIKE ? ORDER BY rowid`, asked.stored).toArray();
  const mine = found.filter((row) => {
    const bare = bareReference(String(row.item));
    if (!bare) return false;
    const stored = { provider: bare.provider, name: bare.name, at: Number(row.at) };
    const position = { table, row: Number(row.n) };
    const owner = resolveRecord(runRepos(sql, table, String(row.id)), links, stored, position);
    return belongs({ label: stored, repo: owner }, wanted);
  });
  return mine.map((row) => String(row.id));
}
