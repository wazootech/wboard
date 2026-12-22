import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { PresenceRecord } from "@/presence/types.ts";

/**
 * leaseRefusal says why a new run may not claim a work item that is claimed now, and how to free it, or undefined when
 * nothing claims it. `runOf` gives the run a claim is under, when it is one.
 */
export function leaseRefusal(
  held: PresenceRecord[],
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
  const other = "it may be a run of another repository that had this name";
  const stop = `To stop it, retract its delegation ${run.delegation}, then start again`;
  return `${task} is held by ${lease.login}'s run ${run.id} ${until}; ${other}. ${stop}`;
}
