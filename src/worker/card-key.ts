import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { repoOfRun } from "@/worker/run-repo.ts";
import { createRunTables } from "@/worker/run-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** CardKey names the card a run's records show on, or undefined when no card can be told to be theirs. */
export type CardKey = (runId: string, task: string) => string | undefined;

const LATEST = `SELECT kind, instance, name, name_key, last_seen FROM repository_names WHERE repo_id = ?
  ORDER BY last_seen DESC, seq DESC LIMIT 1`;
const TAKEN = `SELECT 1 FROM repository_names
  WHERE kind = ? AND instance = ? AND name_key = ? AND repo_id <> ? AND last_seen > ?`;

/**
 * cardKeys puts a run's records under the name its repository was last seen with (#250), so they follow a rename. A
 * repository whose last name another has been seen under since has no card: that name's card is the other's. A run
 * with no registry row stays under its own name.
 */
export function cardKeys(sql: SpendSql): CardKey {
  return (runId, task) => {
    const repo = repoOfRun(sql, runId);
    const row = repo && sql.exec(LATEST, repo).toArray()[0];
    if (!repo || !row) return task;
    const [kind, instance, key] = [String(row.kind), String(row.instance), String(row.name_key)];
    if (sql.exec(TAKEN, kind, instance, key, repo, Number(row.last_seen)).toArray().length > 0) return undefined;
    return `${String(row.name).toLowerCase()}#${task.split("#")[1]}`;
  };
}

/** onKeys gives each run the card it shows on as its work item, leaving out a run that has none. */
export function onKeys(runs: RunRecord[], keyOf: CardKey): RunRecord[] {
  return runs.flatMap((run) => {
    const task = keyOf(run.id, run.task);
    return task === undefined ? [] : [{ ...run, task }];
  });
}

/** spendOnCards moves each session's spend to its run's card. A session that is no run's stays where it says. */
export function spendOnCards(sql: SpendSql, sessions: SessionSpend[]): SessionSpend[] {
  createRunTables(sql);
  const keyOf = cardKeys(sql);
  const run = `SELECT id FROM sessions WHERE json_extract(detail, '$.nativeId') = ? AND task = ?`;
  return sessions.flatMap((spend) => {
    const found = sql.exec(run, spend.session, spend.task).toArray()[0];
    if (!found) return [spend];
    const task = keyOf(String(found.id), spend.task);
    return task === undefined ? [] : [{ ...spend, task }];
  });
}
