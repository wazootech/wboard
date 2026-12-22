import { bindingKey } from "@/core/scm/repository.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** RunRepo is a run's repository: the registry's ID, and its bindings as the provider numbers them. */
export interface RunRepo {
  repo: string;
  keys: string[];
}

/** CardRepos reads a run's repository from its own registry row, or undefined when it has none. */
export type CardRepos = (runId: string) => RunRepo | undefined;

/** UNREGISTERED knows no run's repository, so every record stays under its own name. */
export const UNREGISTERED: CardRepos = () => undefined;

const ROWS = `SELECT r.run_id, r.repo_id, b.kind, b.instance, b.binding_id
  FROM repository_runs r JOIN repository_bindings b ON b.repo_id = r.repo_id`;

/** load reads every run's repository in a fixed number of queries. */
function load(sql: SpendSql): Map<string, RunRepo> {
  const runs = new Map<string, RunRepo>();
  if (sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray().length === 0) return runs;
  for (const row of sql.exec(ROWS).toArray()) {
    const id = String(row.run_id);
    const found = runs.get(id) ?? { repo: String(row.repo_id), keys: [] };
    runs.set(id, found);
    const provider = { kind: String(row.kind), instance: String(row.instance) };
    found.keys.push(bindingKey({ provider, id: String(row.binding_id) }));
  }
  return runs;
}

/** cardRepos reads the rows once, when first asked. */
export function cardRepos(sql: SpendSql): CardRepos {
  let read: Map<string, RunRepo> | undefined;
  return (runId) => (read ??= load(sql)).get(runId);
}
