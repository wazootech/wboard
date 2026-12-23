import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { PresenceRecord } from "@/presence/types.ts";

/** howToStop is what a person can do today. Releasing the claim would leave the run working, so it is not offered. */
function howToStop({ kind, url, delegation }: RunRecord): string {
  const link = url ? ` (${url})` : "";
  // Stop retracts the run's delegation, so only a legacy run is without it.
  if (delegation) return `the person who started it or an org admin can use Stop on its card${link}`;
  if (kind === "local") return `stop its process on its host${link}`;
  return `stop it in the Claude Console${link}`;
}

/** Claim is a held lease, and whether its run is proven to be of the repository being asked about. */
export type Claim = PresenceRecord & { sameRepository?: boolean };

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
  return `${task} is held by ${lease.login}'s run ${run.id} ${until}.${other} To stop it, ${howToStop(run)}, then start again`;
}
