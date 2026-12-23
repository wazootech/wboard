import { hostPlace } from "@/backend/host-adapter.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { renamed } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { PresenceRecord } from "@/presence/types.ts";

/**
 * howToStop is what a person can do today. Releasing the claim would leave the run working, so it is not offered.
 * `elsewhere` says the run is under another name of the repository, so the card at hand has no Stop for it.
 */
export function howToStop({ kind, url, delegation, meta }: RunRecord, elsewhere = false): string {
  const link = url ? ` (${url})` : "";
  // Stop retracts the run's delegation, so only a legacy run is without it.
  if (delegation && !elsewhere) return `the person who started it or an org admin can use Stop on its card${link}`;
  if (kind === "local" || hostPlace(meta)) return `stop its process on its host${link}`;
  return `stop it in the Claude Console${link}`;
}

/** Claim is a held lease, and whether its run is proven to be of the repository being asked about. */
export type Claim = PresenceRecord & {
  sameRepository?: boolean;
  elsewhere?: boolean;
};

/** claimOf is a held lease as a Start of `task` in repository `repo` meets it. */
export function claimOf(lease: PresenceRecord, task: string, repo?: RepoId): Claim {
  const sameRepository = repo !== undefined && lease.repo === repo;
  // Its card, and so its Stop, is under another name than the one asked for (#537).
  return { ...lease, sameRepository, elsewhere: renamed(lease.task, task) };
}

/**
 * leaseRefusal says why a new run may not claim a work item that is claimed now, and how to free it, or undefined when
 * nothing claims it. `runOf` gives the run a claim is under, when it is one.
 */
export function leaseRefusal(
  held: Claim[],
  { task, pilot }: Pick<RunRecord, "task" | "pilot">,
  runOf: (id: string) => RunRecord | undefined,
): string | undefined {
  const lease = held.find((record) => record.task === task);
  if (!lease) return undefined;
  const until = `until ${new Date(lease.expiresAt).toISOString()} unless renewed`;
  const free = `\`wboard release ${task}\``;
  const run = runOf(lease.session);
  if (!run) {
    if (lease.login === pilot) return `you hold ${task} from ${lease.session}; run ${free}, then start again`;
    return `${lease.login} holds ${task} from ${lease.session} ${until}; ask them to run ${free}`;
  }
  if (isFinal(run.state))
    return `${task} is still held by run ${run.id}, which has ended, ${until}; ${lease.login} can run ${free}`;
  const other = lease.sameRepository ? "" : " It may be a run of another repository that had this name.";
  return `${task} is held by ${lease.login}'s run ${run.id} ${until}.${other} To stop it, ${howToStop(run, lease.elsewhere)}, then start again`;
}
