import type { RunRecord } from "@/core/run.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { memorySql } from "./memory-sql.ts";
import { session } from "./run-world.ts";

export const APP = "acme/app#7";
export const WEB = "acme/web#7";

/** world has repository 1's run under `acme/app`; `renamed` sees it as `acme/Web`, and `reused` gives the name away. */
export function world() {
  const sql = memorySql();
  createRunTables(sql);
  const repos = new RepositoryRegistry(sql, () => 1000);
  const see = (id: string, name: string, readAt: number) =>
    repos.record({ provider: GITHUB, id, name, askedName: name, readAt, providerCreatedAt: 1 }).repo;
  const one = see("1", "acme/app", 10);
  const run = (id: string, over: Partial<RunRecord> = {}, repo?: typeof one) => {
    const record = session({ id, intentKey: id, task: APP, nativeId: `sesn_${id}`, startedAt: Date.now(), ...over });
    saveRun(sql, record, true, repo);
    return record;
  };
  const renamed = () => see("1", "acme/Web", 20);
  const reused = () => see("2", "acme/app", 30);
  const spend = (runId: string): SessionSpend =>
    ({ session: `sesn_${runId}`, task: APP, cents: 5, startedAt: Date.now() }) as SessionSpend;
  return { sql, one, run, see, renamed, reused, spend };
}
