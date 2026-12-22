import type { Flag } from "@/core/scm/backfill.ts";
import type { Cutoff } from "@/core/scm/stored-names.ts";
import type { RepoId } from "@/core/scm/types.ts";

/**
 * RepositoryLink is a person's approval that a stored name meant one repository, from `from` to `to`, the cutoff of the
 * list they approved. It applies to records inside that period only, and never once withdrawn. Rows are never removed
 * or rewritten, apart from being marked withdrawn.
 */
export interface RepositoryLink {
  id: number;
  kind: string;
  instance: string;
  /** name is the stored `owner/repo`, lower-case. */
  name: string;
  repo: RepoId;
  from: number;
  to: number;
  /** rows are the last row positions of the approved list, per table. */
  rows: Cutoff["rows"];
  flags: Flag[];
  approvedBy: number;
  approvedLogin: string;
  approvedAt: number;
  digest: string;
  withdrawnBy: number | null;
  withdrawnLogin: string | null;
  withdrawnAt: number | null;
}

/** appliesAt says whether a link applies to a record of its name made at `at`. */
export const appliesAt = (link: RepositoryLink, at: number): boolean =>
  link.withdrawnAt === null && link.from <= at && at <= link.to;

/** ProposedLink is one link of an approved list, as the Worker read it again. */
export interface ProposedLink {
  name: string;
  /** providerId is GitHub's ID for the repository. */
  providerId: string;
  providerCreatedAt: number | null;
  from: number;
  flags: Flag[];
}

/** Approval is what a person approved and the Worker checked. */
export interface Approval {
  links: ProposedLink[];
  cutoff: Cutoff;
  digest: string;
  by: { userId: number; login: string };
}
