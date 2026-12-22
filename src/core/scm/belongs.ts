import type { ProviderRef, RepoId } from "@/core/scm/types.ts";

/**
 * Resolved is what is known of which repository something means: wboard's ID, "none" when nothing says, or "unclear"
 * when what is stored disagrees.
 */
export type Resolved = RepoId | "none" | "unclear";

/** Label is a dated name of a repository within one provider instance. */
export interface Label {
  provider: ProviderRef;
  /** name is in the form its provider compares names in. */
  name: string;
  at: number;
}

/** Meant is a label and the repository it resolved to. */
export interface Meant {
  label: Label;
  repo: Resolved;
  /**
   * proven is set for what is known and not guessed: the repository a fresh read gave, or a record's own run row. No
   * stored name, sighting or link is proof.
   */
  proven?: boolean;
}

/** onlyOf is the one repository that all of `said` name. */
export function onlyOf(said: readonly RepoId[]): Resolved {
  if (said.length === 0) return "none";
  return said.every((repo) => repo === said[0]) ? (said[0] as RepoId) : "unclear";
}

const isId = (repo: Resolved): repo is RepoId => repo !== "none" && repo !== "unclear";

/** sameLabel says whether two labels are one name at one provider instance. */
export const sameLabel = (a: Label, b: Label): boolean =>
  a.provider.kind === b.provider.kind && a.provider.instance === b.provider.instance && a.name === b.name;

/**
 * belongs is the one answer to whether a stored record is of the wanted repository (#250). One ID on both sides makes
 * it so. A guess may add a record, never set one aside: under the very label wanted, only another repository does,
 * proven on both sides. Where an ID is unknown, the record counts only under that label, as before there were IDs.
 */
export function belongs(record: Meant, wanted: Meant): boolean {
  if (isId(record.repo) && isId(wanted.repo)) {
    if (record.repo === wanted.repo) return true;
    if (wanted.proven && record.proven) return false;
  }
  return sameLabel(record.label, wanted.label);
}
