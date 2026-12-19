import { againKey as keyOf, pullKey } from "@/backend/review-policy/pull.ts";
import type { RunRecord } from "@/core/run.ts";
import { NEVER_TAKEN } from "@/worker/host-runs.ts";

/**
 * A host reviewer that failed because its host never took the run is started once more when that host is back (#374).
 * Writers and fixers keep today's behavior: they may have pushed work, so a person decides.
 */

/** againKey is the intent key of the one restart of a failed review, so a second one is never started. */
export function againKey(failed: RunRecord): string {
  const review = failed.review;
  return keyOf(failed.task, review?.pullRequest ?? "", review?.round ?? 0);
}

/**
 * noShowOf is the pull request's latest reviewer for `writer` when it failed because its host never took it and is not
 * itself a restart, or undefined. A restart that failed the same way is never followed by another.
 */
export function noShowOf(
  writer: RunRecord,
  pullRequest: string,
  sessions: readonly RunRecord[],
): RunRecord | undefined {
  const key = pullKey(writer.task, pullRequest);
  const mine = sessions.filter(
    (s) => s.review?.writer === writer.id && pullKey(writer.task, s.review.pullRequest) === key,
  );
  const last = mine.sort((a, b) => a.startedAt - b.startedAt).at(-1);
  const taken = last?.state === "failed" && last.reason?.endsWith(NEVER_TAKEN) && !last.retryOf;
  return taken ? last : undefined;
}
