import type { RunRecord } from "@/core/run.ts";
import { readRuns } from "@/worker/run-tables.ts";
import { belongs, type Label, type Meant, onlyOf } from "@/core/scm/belongs.ts";
import { bareReference } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { storedLinks } from "@/worker/link-store.ts";
import { meantBy, resolveRecord } from "@/worker/repository-resolve.ts";
import { LIVE } from "@/worker/run-windows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** ItemTable is a table whose rows are looked up by work item through idsOfItem. */
export type ItemTable = "sessions" | "delegations";

const RUN_TABLE = "sessions";

// Each row with the repository its runs' registry rows name, in one query: a delegation gives a line per run.
const SHAPES = {
  sessions: {
    item: "task",
    at: "t.started_at",
    join: "LEFT JOIN repository_runs r ON r.run_id = t.id",
  },
  delegations: {
    item: "work_item",
    // Drafted first, as the backfill report dates it, so a link covers what the person was shown.
    at: "COALESCE(json_extract(t.detail, '$.draftedAt'), t.granted_at)",
    join: `LEFT JOIN ${RUN_TABLE} s ON s.delegation = t.id LEFT JOIN repository_runs r ON r.run_id = s.id`,
  },
};

const has = (sql: SpendSql, table: string) =>
  sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;

type Found = { n: number; id: string; item: string; at: number; runs: RepoId[] };

/** rowsOf reads the rows a condition selects, oldest first, each with its runs' repositories. */
function rowsOf(sql: SpendSql, table: ItemTable, where: string, ...bindings: string[]): Found[] {
  const { item, at, join } = SHAPES[table];
  const runs = has(sql, "repository_runs") && has(sql, "sessions");
  const query =
    `SELECT t.rowid AS n, t.id AS id, t.${item} AS item, ${at} AS at, ${runs ? "r.repo_id" : "NULL"} AS repo ` +
    `FROM ${table} t ${runs ? join : ""} WHERE ${where.replace("$item", `t.${item}`)} ORDER BY t.rowid`;
  const found = new Map<string, Found>();
  for (const row of sql.exec(query, ...bindings).toArray()) {
    const id = String(row.id);
    const one = found.get(id) ?? { n: Number(row.n), id, item: String(row.item), at: Number(row.at), runs: [] };
    if (row.repo !== null) one.runs.push(row.repo as RepoId);
    found.set(id, one);
  }
  return [...found.values()];
}

/** Meaning is what the asker knows of the rows it wants. */
export interface Meaning {
  /** repo is the repository the Worker just read for the work item. It proves which one is meant. */
  repo?: RepoId;
  /** delegation is the delegation asking, whose own runs say which repository is meant. */
  delegation?: string;
  /** live narrows a lookup of runs to those that have not ended. */
  live?: boolean;
  /** recorded lets the rows under the very reference say which repository, when no one is known to hold it now. */
  recorded?: boolean;
}

/** wantedBy is which repository the asker means: by its read, else by its delegation's runs, else by the name. */
function wantedBy(sql: SpendSql, label: Label, { repo, delegation }: Meaning): Meant {
  if (repo) return { label, repo, proven: true };
  const own = onlyOf(delegation ? rowsOf(sql, "delegations", "t.id = ?", delegation).flatMap((r) => r.runs) : []);
  return own === "none" ? meantBy(sql, label) : { label, repo: own };
}

/**
 * idsOfItem lists the IDs of the rows of a work item, oldest first, rows stored under its repository's earlier names
 * included (#250). It only reads. With nothing in the registry it is the rows of the exact reference, and with
 * something it never leaves one of those out on a guess.
 */
export function idsOfItem(sql: SpendSql, table: ItemTable, task: string, meaning: Meaning = {}): string[] {
  const narrow = meaning.live ? ` AND t.${LIVE}` : "";
  const asked = bareReference(task);
  if (!asked || !has(sql, "repository_runs")) return rowsOf(sql, table, `$item = ?${narrow}`, task).map((r) => r.id);
  const links = storedLinks(sql);
  let wanted = wantedBy(sql, { provider: asked.provider, name: asked.name, at: Date.now() }, meaning);
  // Asked by a name the repository has left, its rows there still say which it is, and its later ones count.
  if (meaning.recorded && wanted.repo === "none")
    wanted = { ...wanted, repo: onlyOf(rowsOf(sql, table, "$item = ?", task).flatMap((r) => r.runs)) };
  // Runs are read by item number, through its index, so a sweep does not scan them all for each writer.
  const number = asked.stored.slice(1);
  const byNumber = table === "sessions" ? " AND substr(t.task, instr(t.task, '#')) = ?" : "";
  const found = rowsOf(sql, table, `$item LIKE ?${byNumber}${narrow}`, asked.stored, ...(byNumber ? [number] : []));
  const mine = found.filter((row) => {
    const bare = bareReference(row.item);
    if (!bare) return false;
    const stored = { provider: bare.provider, name: bare.name, at: row.at };
    const repo = resolveRecord(row.runs, links, stored, { table, row: row.n });
    // Only the run's own registry row may set it aside: a link adds, and never excludes.
    return belongs({ label: stored, repo, proven: row.runs.length > 0 }, wanted);
  });
  return mine.map((row) => row.id);
}

/** runsOfItem returns every run of a work item, oldest first, earlier repository names included (#250). */
export function runsOfItem(sql: SpendSql, task: string, repo?: RepoId): RunRecord[] {
  const ids = JSON.stringify(idsOfItem(sql, "sessions", task, { recorded: true, repo }));
  return readRuns(sql, "id IN (SELECT value FROM json_each(?))", [ids]);
}
