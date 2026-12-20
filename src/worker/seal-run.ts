import type { RunRecord } from "@/core/run.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";

/** providerEndOf says how the run's provider ended: done or released is reported, a stop is stopped, a lapsed lease is lease_expired. */
export function providerEndOf(run: RunRecord): CheckpointSeal["providerEnd"] {
  if (run.endedBy === "stop") return "stopped";
  return run.endedBy === "lease-expiry" ? "lease_expired" : "reported";
}

/** lastAttemptId is the ID of the run's last attempt, or null for a run with none. */
export function lastAttemptId(run: RunRecord): string | null {
  return run.attempts.at(-1)?.id ?? null;
}

/** sameScopes is true when two seals learned the same thing: each scope has the same status, failure, endRef and patchIdentity. */
export function sameScopes(a: CheckpointSeal, b: CheckpointSeal): boolean {
  const key = (s: CheckpointSeal) =>
    JSON.stringify(s.scopes.map((x) => [x.repository, x.status, x.failure, x.endRef, x.patchIdentity]));
  return key(a) === key(b);
}

/** latestSeal is the run's seal that nothing supersedes. */
export function latestSeal(seals: readonly CheckpointSeal[]): CheckpointSeal | undefined {
  const superseded = new Set(seals.map((s) => s.supersedesSealId));
  return seals.filter((s) => !superseded.has(s.id)).at(-1);
}
