import type { RetryLink } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { failureReasonOf } from "@/core/run-events.ts";

/**
 * retriesOf lists the runs that retry another, each with the run it follows and why that one ended. The reason is
 * derived here from the predecessor's own end, never stored, so it is always a canonical failure reason (#301).
 */
export function retriesOf(runs: RunRecord[]): RetryLink[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const links: RetryLink[] = [];
  for (const run of runs) {
    if (!run.retryOf) continue;
    const before = byId.get(run.retryOf);
    links.push({
      run: run.id,
      retryOf: run.retryOf,
      reason: before ? failureReasonOf(before.endedBy, before.cause) : null,
      ended: before?.state ?? null,
    });
  }
  return links;
}
