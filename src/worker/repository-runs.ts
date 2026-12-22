import type { RepoId } from "@/core/scm/types.ts";
import type { RunRepository } from "@/worker/repository-shapes.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** runRepository returns the repository a run was started on, or undefined when none was recorded. */
export function runRepository(sql: SpendSql, runId: string): RunRepository | undefined {
  const query = "SELECT repo_id, asked_name, at FROM repository_runs WHERE run_id = ?";
  const row = sql.exec(query, runId).toArray()[0];
  return row && { repo: row.repo_id as RepoId, askedName: String(row.asked_name), at: Number(row.at) };
}

/** keepRunRepository writes a run's repository. The table refuses a second row for one run. */
export function keepRunRepository(sql: SpendSql, runId: string, { repo, askedName, at }: RunRepository): void {
  const query = "INSERT INTO repository_runs (run_id, repo_id, asked_name, at) VALUES (?, ?, ?, ?)";
  sql.exec(query, runId, repo, askedName, at);
}
