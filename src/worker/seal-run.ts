import type { RunRecord } from "@/core/run.ts";
import { rollup } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SettlementState } from "@/core/seal/types.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { isWriteRun, scopeFor, sealOf } from "@/backend/review-policy/seal-scope.ts";

/** SEAL_SWEEP_MAX caps the runs one sweep seals, so a backlog costs a few GitHub reads a tick, never a burst. */
export const SEAL_SWEEP_MAX = 10;

/** SealRunDeps is what sealing a run needs from the sync's deps. */
export type SealRunDeps = Pick<SyncDeps, "internal" | "now" | "review">;

/**
 * sealRun captures what a write run pushed and stores it as a seal, once the run has ended (#311). It returns at once
 * for a reviewer, a legacy run, a run that ended before seals existed, or when review (and so GitHub access) is off. A
 * run already ready or failed is left alone unless `force` (a person's recapture, #313). It says where the run's evidence now stands.
 */
export async function sealRun(
  deps: SealRunDeps,
  run: RunRecord,
  options: { force?: boolean } = {},
): Promise<SettlementState | undefined> {
  const { internal, review } = deps;
  const org = internal.org;
  if (!review || !org || !internal.seal || !internal.sealsFor || !internal.sealsSince) return undefined;
  if (!isWriteRun(run)) return undefined;
  const endedAt = run.endedAt ?? 0;
  if (endedAt < (await internal.sealsSince())) return undefined;
  const prior = await internal.sealsFor(run.id);
  const latest = latestSeal(prior);
  const now = deps.now();
  // `force` is a person's recapture: it skips the return for a run already ready or failed.
  if (!options.force && latest && latest.scopes[0]?.status !== "missing")
    return rollup(latest.scopes, { endedAt, now });
  const scope = await scopeFor(review, run, now);
  if (!scope) return undefined;
  const stored = await internal.seal(sealOf(org, run, scope, prior, now), { force: options.force });
  return rollup(stored.scopes, { endedAt, now });
}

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
