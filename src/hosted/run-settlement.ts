import type { RunRecord } from "@/core/run.ts";
import { evidenceView } from "@/core/seal/view.ts";
import type { DelegationRun } from "@/web/delegation-routes.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * withSettlement adds each write run's settlement and unsettled repositories to its run line (#313). A reviewer's line
 * gets none, and a legacy or pre-seal run reads not_applicable.
 */
export async function withSettlement(
  internal: Internal,
  lines: DelegationRun[],
  runs: readonly RunRecord[],
): Promise<DelegationRun[]> {
  const since = (await internal.sealsSince?.()) ?? Infinity;
  return Promise.all(
    runs.map(async (r, i) => {
      const ended = r.endedAt;
      const write = !!r.delegation && !r.legacy && ended !== undefined && ended >= since;
      if (ended === undefined && !r.review) return lines[i] as DelegationRun;
      const evidence = evidenceView({
        seals: write ? ((await internal.sealsFor?.(r.id)) ?? []) : [],
        endedAt: ended ?? 0,
        now: Date.now(),
        role: r.review ? "read" : write ? "write" : "predates",
      });
      return {
        ...(lines[i] as DelegationRun),
        ...(evidence && { settlement: evidence.state, unsettled: evidence.unsettled }),
      };
    }),
  );
}
