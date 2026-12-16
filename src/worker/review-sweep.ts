import { nextRound } from "@/backend/review-policy/record.ts";
import { startReview, stopSession } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/**
 * Keeping reviews moving (#150): a reviewer that runs too long is stopped and failed, so it never blocks its task, and
 * a writer whose review a sync missed gets one later.
 */

/** REVIEWER_MAX_MS is how long a reviewer may stay live before sync stops it and fails it. */
export const REVIEWER_MAX_MS = 30 * 60_000;

/** REVIEWER_HARD_MS is when sync fails a reviewer it still cannot stop, so a stuck stop cannot hold the task forever. */
export const REVIEWER_HARD_MS = 60 * 60_000;

/** isNotFound is true for an error the backend answered with 404: the session is gone. */
export const isNotFound = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;

/** expiry says why a reviewer that ran past REVIEWER_MAX_MS ends now, or undefined to keep it live and retry the stop. */
function expiry(age: number, stopped: boolean, lost: boolean): string | undefined {
  if (stopped) return `the review ran past ${REVIEWER_MAX_MS / 60_000} minutes`;
  if (lost) return "the review ran too long, and its session was lost";
  if (age > REVIEWER_HARD_MS) return `the review ran past ${REVIEWER_HARD_MS / 60_000} minutes, and stopping it failed`;
  return undefined;
}

/**
 * expireReviewer stops a live reviewer older than REVIEWER_MAX_MS, such as one that never runs a turn, then fails it
 * and closes its spend. When the stop fails, the record stays live and the next sync tries again, unless the session
 * is lost (404) or the reviewer is past REVIEWER_HARD_MS; then it fails anyway, and its budget caps what it can spend.
 * Its final spend uses the usage read now, not the last sync's, when the backend still reports it.
 */
export async function expireReviewer(deps: SyncDeps, record: SessionRecord, lost = false): Promise<void> {
  const age = deps.now() - record.startedAt;
  if (!record.review || age <= REVIEWER_MAX_MS) return;
  const failure = await stopSession(deps.adapter, record.nativeId);
  const reason = expiry(age, !failure, lost || (failure !== undefined && isNotFound(failure.error)));
  if (!reason) return void console.warn("wboard expire:", record.id, "could not stop the reviewer; retrying");
  const usage = (await deps.adapter.usage?.(record.nativeId).catch(() => undefined)) ?? record.usage;
  await deps.internal.update(record.id, { move: { state: "failed", endedBy: "adapter", reason }, usage });
  await deps.internal.recordSpend(spendFrom(record, usage, deps.now()));
}

/**
 * sweepMissedReviews starts the review for each recent writer, or fixer, that completed with a done link but has none for its round, as when a
 * sync ended between the writer's end and its reviewer's start. startReview reserves by pull request and round, so a
 * review already started, or failed, is never started again.
 */
export async function sweepMissedReviews(deps: SyncDeps): Promise<void> {
  if (!deps.review) return;
  for (const writer of await deps.internal.unreviewed(deps.adapter.id)) {
    if (writer.adapter !== deps.adapter.id || writer.review || !writer.done) continue;
    await startReview(deps, writer, writer.done, nextRound(writer));
  }
}
