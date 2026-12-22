import type { SpendSql } from "@/worker/spend.ts";

/** Cards says which name's card a run's records show on. */
export interface Cards {
  /** key is that name, or undefined when no name is certainly its repository's. */
  key(runId: string, task: string): string | undefined;
  /** proven says whether the run has a registry row, so its repository is known. */
  proven(runId: string): boolean;
}

/** UNMOVED leaves every record on the name it was made under. */
export const UNMOVED: Cards = { key: (_, task) => task, proven: () => false };

interface Sighting {
  /** at is the provider and name compared by, so one name at one provider. */
  at: string;
  name: string;
  seen: number;
}

/** load reads the whole registry in a fixed number of queries. */
function load(sql: SpendSql) {
  const runs = new Map<string, string>();
  const latest = new Map<string, Sighting>();
  const holder = new Map<string, { repo: string; seen: number }>();
  const tables = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray();
  if (tables.length === 0) return { runs, latest, holder };
  for (const row of sql.exec("SELECT run_id, repo_id FROM repository_runs").toArray())
    runs.set(String(row.run_id), String(row.repo_id));
  if (runs.size === 0) return { runs, latest, holder };
  const names = "SELECT repo_id, kind, instance, name_key, last_seen FROM repository_names";
  for (const row of sql.exec(`${names} ORDER BY last_seen, seq`).toArray()) {
    const [repo, seen] = [String(row.repo_id), Number(row.last_seen)];
    const at = JSON.stringify([row.kind, row.instance, row.name_key]);
    latest.set(repo, { at, name: String(row.name_key), seen });
    holder.set(at, { repo, seen });
  }
  return { runs, latest, holder };
}

/**
 * cardKeys puts a run's records under the name its repository was last seen with (#250), so they follow a rename. There
 * is no certain name once another repository has been seen under that one since. A run with no registry row stays
 * under its own name. The registry is read once, when first asked.
 */
export function cardKeys(sql: SpendSql): Cards {
  let read: ReturnType<typeof load> | undefined;
  const registry = () => (read ??= load(sql));
  return {
    proven: (runId) => registry().runs.has(runId),
    key(runId, task) {
      const { runs, latest, holder } = registry();
      const repo = runs.get(runId);
      const last = repo === undefined ? undefined : latest.get(repo);
      if (!last) return task;
      const now = holder.get(last.at)!;
      if (now.repo !== repo && now.seen > last.seen) return undefined;
      return `${last.name}#${task.split("#")[1]}`;
    },
  };
}
