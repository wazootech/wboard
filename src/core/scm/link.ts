import type { Flag } from "@/core/scm/backfill.ts";
import type { Cutoff } from "@/core/scm/stored-names.ts";
import type { ProviderRef, RepoId } from "@/core/scm/types.ts";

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
  /** providerId and repoName are the provider's ID and name for it, as approved. */
  providerId: string;
  repoName: string;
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

/** StorageName is where a record is stored: a table, or the prefix of a key. */
export type StorageName =
  | "delegations"
  | "sessions"
  | "spend"
  | "verdicts"
  | "seals"
  | "events"
  | "messages"
  | "seal_waivers"
  | "seal_waiver_revocations"
  | "records"
  | "hostrun";

/** LinkedRecord is one stored record: the name it holds, where it is stored, its row position and own time. */
export interface LinkedRecord {
  provider: ProviderRef;
  /** name is the `owner/repo` the record holds, in the form its provider compares names in. */
  name: string;
  table: StorageName;
  /** position is the record's rowid, or null where the table has none that stays. */
  position: number | null;
  at: number | null;
}

/** UNPOSITIONED are where a record has no position that stays: two tables that replace rows, and two key prefixes. */
const UNPOSITIONED = new Set<StorageName>(["spend", "messages", "records", "hostrun"]);

/**
 * appliesTo says whether a link applies to a record: of its name, of the same provider instance, the link not
 * withdrawn, dated inside its period, and, where the table has positions, stored no later than the last row the approved
 * list judged. For spend and messages, and for presence and host runs, only the time is checked. It cannot tell apart a
 * row written or replaced after the approval but dated inside the period, so such a row matches although nobody saw it.
 */
export function appliesTo(link: RepositoryLink, record: LinkedRecord): boolean {
  const { provider, name, table, position, at } = record;
  if (name !== link.name) return false;
  if (provider.kind !== link.kind || provider.instance !== link.instance) return false;
  if (link.withdrawnAt !== null || at === null || at < link.from || at > link.to) return false;
  return UNPOSITIONED.has(table) || (position !== null && position <= (link.rows[table] ?? 0));
}

/** ProposedLink is one link of an approved list, as the Worker read it again. */
export interface ProposedLink {
  provider: ProviderRef;
  name: string;
  /** providerId is the provider's ID for the repository. */
  providerId: string;
  providerCreatedAt: number | null;
  currentName: string;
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
