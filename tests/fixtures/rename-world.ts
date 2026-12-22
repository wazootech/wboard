import { newRecord } from "@/backend/records.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { idsOfItem } from "@/worker/item-rows.ts";
import { createLinkTables, LINKS_TABLE } from "@/worker/link-tables.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { startGrant, type StartGrantRequest } from "@/worker/start-grant.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { FORGE } from "./fake-provider.ts";
import { memorySql } from "./memory-sql.ts";
import { session } from "./run-world.ts";
import { startWorld } from "./start-world.ts";

/** MODEL, APP and WEB are the model and the two names of one work item that the rename tests use. */
export const MODEL = "claude-sonnet-5-5";
export const APP = "acme/app#7";
export const WEB = "acme/web#7";

/** Sql is the in-memory database of these tests. */
export type Sql = ReturnType<typeof memorySql>;

/** seer records in the registry that repository `id` was seen under `name` when the run `runId` started. */
export function seer(sql: Sql) {
  let at = 0;
  const registry = new RepositoryRegistry(sql, () => at);
  let runs = 0;
  return (id: string, name: string, runId = `ws_seen_${runs}`) => {
    at += 10 + runs++;
    const sighting = { provider: GITHUB, id, name, providerCreatedAt: 1, readAt: at, runId, askedName: name };
    return registry.record(sighting).repo;
  };
}

/** world is a Start world whose `start` asks for one work item in a new intent window each time. */
export function world() {
  const w = startWorld();
  const see = seer(w.sql as Sql);
  const start = (task: string, over: Partial<StartGrantRequest> = {}) => {
    w.now.at += 120_000;
    const who = { userId: 42, login: "ada" };
    const run = newRecord({ pilot: who, task, model: MODEL, payer: "org" }, new FakeAdapter(), w.now.at);
    return startGrant(w.grants, { run, models: [MODEL], ...over });
  };
  const run = (task: string, repo: string) => {
    const result = start(task);
    if (result.kind !== "new") throw new Error(`expected a new run, got ${result.kind}`);
    see(repo, task.split("#")[0] as string, result.session.id);
    return result.session;
  };
  return { ...w, see, start, run };
}

/** stored is a run table with one run of `acme/app#7` under no registry row, and the registry knowing repository 1. */
export function stored() {
  const sql = memorySql();
  createRunTables(sql);
  createLinkTables(sql);
  const see = seer(sql);
  saveRun(sql, session({ id: "ws_old", startedAt: 100 }), true);
  const link = (repo: string, over: { from?: number; to?: number; rows?: number } = {}) =>
    sql.exec(
      `INSERT INTO ${LINKS_TABLE} (kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags,
       approved_by, approved_login, approved_at, digest) VALUES ('github', 'github.com', 'acme/app', ?, '1', 'acme/web', ?, ?, ?, '[]', 42, 'ada', 1, 'd')`,
      repo,
      over.from ?? 0,
      over.to ?? 200,
      JSON.stringify({ sessions: over.rows ?? 1, delegations: over.rows ?? 1 }),
    );
  return { sql, see, link, of: (task: string) => idsOfItem(sql, "sessions", task) };
}

/** bind gives a repository a second binding, at the fake provider, and a name seen there. */
export function onForge(sql: Sql, repo: RepoId, name: string) {
  sql.exec("INSERT INTO repository_bindings VALUES (?, ?, 'R-one', ?, 1)", FORGE.kind, FORGE.instance, repo);
  sql.exec(
    "INSERT INTO repository_names (kind, instance, name, name_key, repo_id, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 1, 5)",
    FORGE.kind,
    FORGE.instance,
    name,
    name,
    repo,
  );
}
