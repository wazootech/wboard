import { belongs, ownerOf } from "@/core/scm/belongs.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { appliesAt, type RepositoryLink } from "@/core/scm/link.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { storedLinks } from "@/worker/link-store.ts";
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

const column = (sql: SpendSql, query: string, ...bindings: (string | number)[]): string[] =>
  sql
    .exec(query, ...bindings)
    .toArray()
    .map((row) => String(Object.values(row)[0]));

/** runRepos are the repositories the registry rows of a record's runs name. */
const runRepos = (sql: SpendSql, table: ItemTable, id: string): RepoId[] =>
  has(sql, "sessions") ? (column(sql, SHAPES[table].runs, id) as RepoId[]) : [];

/** covers stands in for link.ts's check by table, row position and time until v1-250c brings it (#250). */
const covers = (link: RepositoryLink, table: ItemTable, row: number, at: number) =>
  appliesAt(link, at) && row <= (link.rows[table] ?? 0);

/** holderOf is the repository last seen under a name, unless it has been seen under another one since. */
function holderOf(sql: SpendSql, name: string): RepoId | undefined {
  const last =
    "SELECT repo_id FROM repository_names n WHERE kind = ? AND instance = ? AND name_key = ? AND " +
    "seq = (SELECT MAX(seq) FROM repository_names WHERE repo_id = n.repo_id) " +
    "AND seq = (SELECT MAX(seq) FROM repository_names WHERE kind = n.kind AND instance = n.instance AND name_key = n.name_key)";
  return column(sql, last, GITHUB.kind, GITHUB.instance, name)[0] as RepoId | undefined;
}

/** namesOf are the names the registry and the links have for a repository. */
function namesOf(sql: SpendSql, repo: RepoId, links: RepositoryLink[]): string[] {
  const seen =
    "SELECT name_key FROM repository_names WHERE repo_id = ? UNION SELECT lower(asked_name) FROM repository_runs WHERE repo_id = ?";
  return [...column(sql, seen, repo, repo), ...links.filter((l) => l.repo === repo).map((l) => l.name)];
}

/**
 * idsOfItem lists the IDs of the rows of a work item, oldest first, rows stored under its repository's earlier names
 * included (#250). `delegation` is the delegation asking, whose own runs say which repository is meant; without one the
 * name's last holder is. It only reads. With nothing in the registry it is the rows of the exact work item.
 */
export function idsOfItem(sql: SpendSql, table: ItemTable, task: string, delegation?: string): string[] {
  const { item, at } = SHAPES[table];
  const [name = "", number] = task.split("#");
  const registry = has(sql, "repository_runs");
  const links = registry ? storedLinks({ sql } as EventLog) : [];
  const meant = registry && delegation ? runRepos(sql, "delegations", delegation) : [];
  const repo = registry ? (ownerOf(meant, []) ?? holderOf(sql, name)) : undefined;
  const names = [...new Set([name, ...(repo ? namesOf(sql, repo, links) : [])])];
  const items = names.map((n) => (number === undefined ? n : `${n}#${number}`));
  const marks = items.map(() => "?").join(", ");
  const query = `SELECT rowid AS n, id, ${item} AS item, ${at} AS at FROM ${table} WHERE ${item} IN (${marks}) ORDER BY rowid`;
  const rows = sql.exec(query, ...items).toArray();
  const ids = rows.filter((row) => {
    if (!registry) return true;
    const stored = String(row.item).split("#")[0] as string;
    const covering = links.filter((l) => l.name === stored && covers(l, table, Number(row.n), Number(row.at)));
    const owner = ownerOf(
      runRepos(sql, table, String(row.id)),
      covering.map((l) => l.repo),
    );
    return belongs({ name: stored, repo: owner }, { name, repo });
  });
  return ids.map((row) => String(row.id));
}
