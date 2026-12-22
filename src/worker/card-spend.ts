import { groupByTask, type SessionSpend, type TaskSpend } from "@/core/spend.ts";
import { cardRepos } from "@/worker/card-repos.ts";
import type { Part, Placed } from "@/worker/placed.ts";
import type { SpendSql } from "@/worker/spend.ts";

const RUNS = `SELECT s.id, s.task AS item, json_extract(s.detail, '$.nativeId') AS native
  FROM sessions s JOIN repository_runs r ON r.run_id = s.id`;

/**
 * spendParts sums the spend of each name, and again apart for each repository whose runs spent it (#250). A session's
 * run is found by the harness's session ID and the work item.
 */
export function spendParts(sql: SpendSql, sessions: SessionSpend[]): Placed<TaskSpend> {
  const data = Object.fromEntries(groupByTask(sessions));
  const rowed = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray().length > 0;
  const runs = new Map(
    (rowed ? sql.exec(RUNS).toArray() : []).map((row) => [`${row.native} ${row.item}`, String(row.id)]),
  );
  const repos = cardRepos(sql);
  const groups = Map.groupBy(sessions, (spend) => {
    const run = runs.get(`${spend.session} ${spend.task}`);
    return run && repos(run) ? `${spend.task} ${repos(run)!.repo}` : "";
  });
  groups.delete("");
  const parts: Part<TaskSpend>[] = [...groups.values()].map((lines) => {
    const { session, task } = lines[0]!;
    const { repo, keys } = repos(runs.get(`${session} ${task}`)!)!;
    return { task, repo, keys, at: 0, value: groupByTask(lines).get(task)! };
  });
  return { data, at: {}, parts };
}
