import { type Label, onlyOf, type Resolved } from "@/core/scm/belongs.ts";
import { appliesAt, type RepositoryLink } from "@/core/scm/link.ts";
import type { RepoId, RepoRef } from "@/core/scm/types.ts";
import type { SpendSql } from "@/worker/spend.ts";

type Row = Record<string, unknown>;

/** Position is where a record is stored. */
export interface Position {
  table: string;
  row: number;
}

const rows = (sql: SpendSql, query: string, ...bindings: (string | number)[]) =>
  sql.exec(query, ...bindings).toArray() as Row[];

// A provider's ID leads to the repository through its binding, and must lead to the one the ref names.
function ofRef(sql: SpendSql, { repo, binding }: RepoRef): Resolved {
  const { provider, id } = binding;
  const query = "SELECT repo_id FROM repository_bindings WHERE kind = ? AND instance = ? AND binding_id = ?";
  const [bound] = rows(sql, query, provider.kind, provider.instance, id);
  if (!bound) return "none";
  return bound.repo_id === repo ? repo : "unclear";
}

// The sightings that cover the time say who held the name. After the last one, its repository still holds it unless
// it has been seen under another name since. Between sightings, nothing says.
function ofLabel(sql: SpendSql, { provider, name, at }: Label): Resolved {
  const query =
    "SELECT repo_id, first_seen, last_seen, seq = (SELECT MAX(seq) FROM repository_names WHERE repo_id = n.repo_id) " +
    "AS still FROM repository_names n WHERE kind = ? AND instance = ? AND name_key = ? ORDER BY seq";
  const periods = rows(sql, query, provider.kind, provider.instance, name);
  const covering = periods.filter((p) => Number(p.first_seen) <= at && at <= Number(p.last_seen));
  if (covering.length > 0) return onlyOf(covering.map((p) => p.repo_id as RepoId));
  const last = periods.at(-1);
  return last && Number(last.still) === 1 && at > Number(last.last_seen) ? (last.repo_id as RepoId) : "none";
}

/** resolveRepository says which repository a ref, or a dated name at a provider, means. It only reads. */
export function resolveRepository(sql: SpendSql, of: RepoRef | Label): Resolved {
  return "binding" in of ? ofRef(sql, of) : ofLabel(sql, of);
}

/** covers stands in for link.ts's check by table, row position and time until v1-250c brings it (#250). */
const covers = (link: RepositoryLink, { table, row }: Position, at: number) =>
  appliesAt(link, at) && row <= (link.rows[table] ?? 0);

/**
 * resolveRecord says which repository a stored record is of: its runs' registry rows first, and only when there are
 * none the approved links that cover it. A record is never given one by its name alone.
 */
export function resolveRecord(
  runs: readonly RepoId[],
  links: readonly RepositoryLink[],
  { provider, name, at }: Label,
  position: Position,
): Resolved {
  if (runs.length > 0) return onlyOf(runs);
  const covering = links.filter(
    (l) => l.kind === provider.kind && l.instance === provider.instance && l.name === name && covers(l, position, at),
  );
  return onlyOf(covering.map((l) => l.repo));
}
