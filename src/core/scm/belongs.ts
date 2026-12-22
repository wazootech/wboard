import type { RepoId } from "@/core/scm/types.ts";

/** Attributed is a repository name and, where something stored says, whose it is. */
export interface Attributed {
  /** name is `owner/repo`, lower-case. */
  name: string;
  repo?: RepoId;
}

/**
 * ownerOf is the repository a stored record is of, or undefined where nothing says. Its runs' registry rows come first,
 * and the approved links that cover it only when there are none. Rows that disagree say nothing.
 */
export function ownerOf(runs: readonly RepoId[], links: readonly RepoId[]): RepoId | undefined {
  const said = runs.length > 0 ? runs : links;
  return said.every((repo) => repo === said[0]) ? said[0] : undefined;
}

const account = (name: string) => name.split("/")[0];

/**
 * belongs is the one answer to whether a stored record is of the wanted repository (#250). Where both repositories are
 * known, they decide, and only within one account: a transfer carries nothing across. Otherwise the exact name does.
 */
export function belongs(record: Attributed, wanted: Attributed): boolean {
  if (record.repo && wanted.repo) return record.repo === wanted.repo && account(record.name) === account(wanted.name);
  return record.name === wanted.name;
}
