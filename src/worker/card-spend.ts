import { groupByTask, type SessionSpend, type TaskSpend } from "@/core/spend.ts";
import type { Placed } from "@/worker/placed.ts";
import { cardKeys } from "@/worker/card-key.ts";
import type { SpendSql } from "@/worker/spend.ts";

const ROWED = `SELECT *, json_extract(detail, '$.nativeId') AS native FROM sessions
  WHERE id IN (SELECT run_id FROM repository_runs)`;

/**
 * spendOnCards moves each session's spend to its run's card (#250). A session that is no run's, or whose run has no
 * card, stays where it says. `moved` lists the spend its own name's card no longer shows.
 */
export function spendOnCards(sql: SpendSql, sessions: SessionSpend[]): Placed<TaskSpend> {
  const cards = cardKeys(sql);
  const rowed = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray().length > 0;
  const runs = new Map(
    (rowed ? sql.exec(ROWED).toArray() : []).map((row) => [`${row.native} ${row.task}`, String(row.id)]),
  );
  const kept: SessionSpend[] = [];
  const gone = new Map<string, { task: string; on?: string; sessions: SessionSpend[] }>();
  for (const spend of sessions) {
    const run = runs.get(`${spend.session} ${spend.task}`);
    const on = run === undefined ? spend.task : cards.key(run, spend.task);
    if (on !== undefined) kept.push(on === spend.task ? spend : { ...spend, task: on });
    if (on === spend.task) continue;
    const key = `${spend.task} ${on}`;
    const group = gone.get(key) ?? { task: spend.task, ...(on !== undefined && { on }), sessions: [] };
    gone.set(key, group);
    group.sessions.push(spend);
  }
  const moved = [...gone.values()].map(({ sessions: lines, ...where }) => ({
    ...where,
    value: groupByTask(lines).get(where.task)!,
  }));
  return { data: Object.fromEntries(groupByTask(kept)), moved };
}
