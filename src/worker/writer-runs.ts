import type { RunRecord } from "@/core/run.ts";
import { runsOfItem } from "@/worker/item-rows.ts";
import { runRepository } from "@/worker/repository-runs.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * runsForWriter returns the runs of a writer's work item as its own repository row has them (#250), with `guessed` on
 * each that neither its own row nor the exact reference puts there. A guessed one may only hold something back.
 */
export function runsForWriter(sql: SpendSql, writer: RunRecord): RunRecord[] {
  const registry = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray().length > 0;
  const rowOf = (run: RunRecord) => (registry ? runRepository(sql, run.id)?.repo : undefined);
  const repo = rowOf(writer);
  return runsOfItem(sql, writer.task, repo).map((run) => {
    const theirs = rowOf(run);
    const sure = run.task === writer.task || (repo !== undefined && theirs === repo);
    return sure ? run : { ...run, guessed: true };
  });
}
