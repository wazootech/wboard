import type { RepoId } from "@/core/scm/types.ts";
import { runRepository } from "@/worker/repository-runs.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** repoOfRun is the repository a run's registry row names, or undefined. It is the only proof a lease or message takes. */
export function repoOfRun(sql: SpendSql, runId: string): RepoId | undefined {
  createRepositoryTables(sql);
  return runRepository(sql, runId)?.repo;
}
