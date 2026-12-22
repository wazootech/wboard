import type { ProviderRules } from "@/core/scm/naming.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import type { KnownName, KnownRepository, NamedRecords } from "@/core/scm/stored-names.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { PAGE, turn } from "@/worker/stored-records.ts";

/** Registry is what the registry knows of one provider, by stored name and by binding. */
export interface Registry {
  runs: Map<string, NamedRecords["runs"]>;
  seen: Map<string, KnownRepository[]>;
  known: Record<string, KnownName[]>;
}

/** START_GAP_MS is how long after a run's start its registry row may be written, for a run with no record of its own. */
const START_GAP_MS = 10_000;

type Row = Record<string, string | number>;

/** eachRow hands `take` every row of a registry table, a page at a time, so other requests get a turn. */
async function eachRow(sql: SpendSql, table: string, key: string, columns: string, take: (row: Row) => void) {
  const query = `SELECT ${key} AS k, ${columns} FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT ?`;
  let after: string | number = key === "seq" ? 0 : "";
  for (;;) {
    const page = sql.exec(query, after, PAGE).toArray() as Row[];
    for (const row of page) take(row);
    if (page.length < PAGE) return;
    after = page.at(-1)!.k!;
    await turn();
  }
}

/**
 * readRegistry reads the registry's repositories of one provider once, all of them, since a cut would hide a contradiction. It
 * joins in memory: SQLite has no index for the join, and took seconds. It reads no table that is not there, and takes
 * nothing recorded after `at`, the report's cutoff.
 */
export async function readRegistry(sql: SpendSql, at: number, rules: ProviderRules): Promise<Registry> {
  const registry: Registry = { runs: new Map(), seen: new Map(), known: {} };
  if (sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'repository_runs'").toArray().length === 0) return registry;
  const { provider, nameKey } = rules;
  const bound = "SELECT repo_id, binding_id FROM repository_bindings WHERE kind = ? AND instance = ?";
  const bindings = sql.exec(bound, provider.kind, provider.instance).toArray() as Row[];
  const ids = new Map(bindings.map((row) => [row.repo_id, String(row.binding_id)]));
  /** spans is each repository's time under each name it was asked for or seen as. */
  const spans = new Map<string, KnownName & { id: string }>();
  const know = (key: string, { id, name, first, last, from }: KnownName & { id: string }) => {
    const span = spans.get(key) ?? { id, name, first, last, from };
    const vouched = from === undefined ? undefined : Math.min(span.from ?? from, from);
    spans.set(key, { id, name, first: Math.min(span.first, first), last: Math.max(span.last, last), from: vouched });
  };
  // A run is recorded just after it starts, so its own start is when its row vouches from.
  const runs = sql.exec("SELECT 1 FROM sqlite_master WHERE name = ?", "sessions").toArray().length > 0;
  const started = runs ? "(SELECT started_at FROM sessions WHERE id = run_id)" : "NULL";
  const counts = new Map<string, Map<string, KnownRepository & { count: number }>>();
  await eachRow(sql, "repository_runs", "run_id", `repo_id, asked_name, at, ${started} AS started`, (row) => {
    const id = ids.get(row.repo_id!);
    if (id === undefined || Number(row.at) > at) return;
    const [repo, name, when] = [row.repo_id as RepoId, nameKey(String(row.asked_name)), Number(row.at)];
    const under = counts.get(name) ?? new Map();
    counts.set(name, under.set(repo, { repo, id, count: (under.get(repo)?.count ?? 0) + 1 }));
    const from = Math.min(Number(row.started ?? when - START_GAP_MS), when);
    know(`${repo} ${name}`, { id, name, first: when, last: when, from });
  });
  // Each period keeps its own span: a repository that left a name and came back did not hold it in between.
  await eachRow(sql, "repository_names", "seq", "repo_id, name_key, first_seen, last_seen", (row) => {
    const id = ids.get(row.repo_id!);
    if (id === undefined || Number(row.first_seen) > at) return;
    const [repo, name] = [row.repo_id as RepoId, String(row.name_key)];
    const seen = registry.seen.get(name) ?? [];
    if (!seen.some((known) => known.id === id)) registry.seen.set(name, [...seen, { repo, id }]);
    // A period seen again after the cutoff ends at the cutoff here.
    const [first, last] = [Number(row.first_seen), Math.min(Number(row.last_seen), at)];
    know(`period ${row.k}`, { id, name, first, last });
  });
  for (const [name, under] of counts) {
    const runs = [...under.values()].sort((a, b) => (a.repo < b.repo ? -1 : 1));
    registry.runs.set(name, runs);
  }
  for (const { id, ...span } of spans.values()) (registry.known[bindingKey({ provider, id })] ??= []).push(span);
  return registry;
}
