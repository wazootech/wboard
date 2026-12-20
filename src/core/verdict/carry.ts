import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { type LiveState, coveredFiles, staleness } from "@/core/verdict/staleness.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";

/** CarryLive is the live state plus the pull request's current head and base. */
export interface CarryLive extends LiveState {
  headSha: string;
  baseSha: string;
}

/**
 * carryOf is the superseding verdict that carries a verdict over a rebase, or undefined when it may not carry: the
 * head did not move, the patch identity changed, or coverage is stale. It is a receipt, not a new review, and keeps
 * the producer's placement. The caller appends it.
 */
export function carryOf(
  verdict: VerdictRecord,
  live: CarryLive,
  now: number,
  id: VerdictId,
): VerdictRecord | undefined {
  if (live.headSha === verdict.headSha) return undefined;
  if (live.identity === null || live.identity !== verdict.patchIdentity) return undefined;
  if (staleness(verdict, live).stale) return undefined;
  const { covers } = verdict.coverage;
  return {
    ...structuredClone(verdict),
    id,
    supersedes: verdict.id,
    headSha: live.headSha,
    baseSha: live.baseSha,
    coverage: { covers: [...covers], syncHash: syncHashOf(coveredFiles(covers, live.files)), syncBase: live.baseTip },
    carry: {
      fromVerdict: verdict.id,
      oldHead: verdict.headSha,
      newHead: live.headSha,
      oldBase: verdict.baseSha,
      newBase: live.baseSha,
    },
    recordedAt: now,
  };
}
