import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { RunRepository } from "@/worker/repository-shapes.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** runRepository returns the repository a run was started on, or undefined when none was recorded. */
export function runRepository(sql: SpendSql, runId: string): RunRepository | undefined {
  const query = "SELECT repo_id, asked_name, at FROM repository_runs WHERE run_id = ?";
  const row = sql.exec(query, runId).toArray()[0];
  return row && { repo: row.repo_id as RepoId, askedName: String(row.asked_name), at: Number(row.at) };
}

/**
 * followedRepository returns the row of the run a reviewer or fixer follows, to be copied as it is, so the copy claims
 * nothing new about a name (#250). A run whose followed run has none gets none: never one by name.
 */
export function followedRepository(sql: SpendSql, { review, fixes }: RunRecord): RunRepository | undefined {
  const followed = fixes?.reviewer ?? review?.writer;
  const table = "SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'";
  if (!followed || sql.exec(table).toArray().length === 0) return undefined;
  return runRepository(sql, followed);
}

/** repositoryInRow is the repository in a run's own row, and undefined too before any run has one. */
export function repositoryInRow(sql: SpendSql, run: string): RepoId | undefined {
  const table = "SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'";
  return sql.exec(table).toArray().length === 0 ? undefined : runRepository(sql, run)?.repo;
}

/** ofAnotherRepository is true only when both runs have a row and the rows differ (#250). */
export function ofAnotherRepository(sql: SpendSql, run: string, other: string): boolean {
  const [mine, theirs] = [repositoryInRow(sql, run), repositoryInRow(sql, other)];
  return mine !== undefined && theirs !== undefined && mine !== theirs;
}

/** keepRunRepository writes a run's repository. The table refuses a second row for one run. */
export function keepRunRepository(sql: SpendSql, runId: string, { repo, askedName, at }: RunRepository): void {
  const query = "INSERT INTO repository_runs (run_id, repo_id, asked_name, at) VALUES (?, ?, ?, ?)";
  sql.exec(query, runId, repo, askedName, at);
}
