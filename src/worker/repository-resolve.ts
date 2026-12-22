import { type Label, type Meant, onlyOf, type Resolved } from "@/core/scm/belongs.ts";
import { appliesTo, type RepositoryLink, type StorageName } from "@/core/scm/link.ts";
import type { RepoId, RepoRef } from "@/core/scm/types.ts";
import type { SpendSql } from "@/worker/spend.ts";

type Row = Record<string, unknown>;

/** Position is where a record is stored: its table, and its rowid there, or null where rows do not stay. */
export interface Position {
  table: StorageName;
  row: number | null;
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

/**
 * meantBy says which repository a dated name at a provider means, by the sightings that cover the time. After the last
 * one, it guesses that its repository still holds the name, unless that provider has shown it under another name since.
 * Between sightings, nothing says. None of it is proof: clocks differ, and a name moves unseen. It only reads.
 */
export function meantBy(sql: SpendSql, label: Label): Meant {
  const { provider, name, at } = label;
  const later =
    "SELECT MAX(seq) FROM repository_names WHERE repo_id = n.repo_id AND kind = n.kind AND instance = n.instance";
  const query =
    `SELECT repo_id, first_seen, last_seen, seq = (${later}) AS still FROM repository_names n ` +
    "WHERE kind = ? AND instance = ? AND name_key = ? ORDER BY seq";
  const periods = rows(sql, query, provider.kind, provider.instance, name);
  const covering = periods.filter((p) => Number(p.first_seen) <= at && at <= Number(p.last_seen));
  if (covering.length > 0) return { label, repo: onlyOf(covering.map((p) => p.repo_id as RepoId)) };
  const last = periods.at(-1);
  const guess = last && Number(last.still) === 1 && at > Number(last.last_seen);
  return { label, repo: guess ? (last.repo_id as RepoId) : "none" };
}

/** resolveRepository says which repository a ref, or a dated name at a provider, means. It only reads. */
export function resolveRepository(sql: SpendSql, of: RepoRef | Label): Resolved {
  return "binding" in of ? ofRef(sql, of) : meantBy(sql, of).repo;
}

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
  const record = { provider, name, table: position.table, position: position.row, at };
  const covering = links.filter((l) => appliesTo(l, record));
  return onlyOf(covering.map((l) => l.repo));
}
