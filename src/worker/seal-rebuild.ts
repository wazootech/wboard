import type { ReadEvent } from "@/core/log/types.ts";
import type { CheckpointSeal, SealSettlement, SettlementState } from "@/core/seal/types.ts";
import { latestSeal } from "@/worker/seal-run.ts";

/**
 * rebuildSettlements recovers each run's settlement from the log's `checkpoint_*` events plus the seals table, with no
 * other input. The state and `partial` come from the latest settlement event; the latest seal and its scope states come
 * from the table, since the log keeps no path lists and a recapture that learns nothing logs nothing. Stale is not here:
 * it needs the live branch head, which only a read has. A missing scope that ages into failure with no recapture also
 * needs the clock of the read.
 */
export function rebuildSettlements(
  events: readonly ReadEvent[],
  seals: readonly CheckpointSeal[],
): Record<string, SealSettlement> {
  const out: Record<string, SealSettlement> = {};
  for (const event of events) {
    const run = event.subject.run_id;
    if (!run || !String(event.kind).startsWith("checkpoint_")) continue;
    const latest = latestSeal(seals.filter((s) => s.runId === run));
    const prior = out[run];
    const settled = event.kind === "checkpoint_settlement_recorded";
    out[run] = {
      runId: run,
      sealId: latest?.id ?? null,
      state: settled ? (event.detail.state as SettlementState) : (prior?.state ?? "pending"),
      scopes: (latest?.scopes ?? []).map((s) => ({ repository: s.repository, state: s.status, failure: s.failure })),
      partial: settled ? event.detail.partial === true : (prior?.partial ?? false),
      waiverId: null,
    };
  }
  return out;
}
