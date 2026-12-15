import { startReview, stopSession } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/**
 * Keeping reviews moving (#150): a reviewer that runs too long is failed and stopped, so it never blocks its task, and a
 * writer whose review a sync missed gets one later.
 */

/** REVIEWER_MAX_MS is how long a reviewer may stay live before sync fails and stops it. */
export const REVIEWER_MAX_MS = 30 * 60_000;

/**
 * expireReviewer fails and stops a live reviewer older than REVIEWER_MAX_MS, such as one whose session cannot be read
 * or never runs a turn. It fails the record even when the stop fails, so a session the backend lost cannot hold the
 * task for good; the session's own budget still caps what it can spend.
 */
export async function expireReviewer(deps: SyncDeps, record: SessionRecord): Promise<void> {
  if (!record.review || deps.now() - record.startedAt <= REVIEWER_MAX_MS) return;
  const stopped = await stopSession(deps.adapter, record.nativeId);
  const minutes = REVIEWER_MAX_MS / 60_000;
  const reason = `the review ran past ${minutes} minutes${stopped ? "" : ", and stopping it failed"}`;
  await deps.internal.update(record.id, { move: { state: "failed", endedBy: "adapter", reason } });
}

/**
 * sweepMissedReviews starts the review for each recent writer that completed with a done link but has none, as when a
 * sync ended between the writer's end and its reviewer's start. startReview reserves by pull request and round, so a
 * review already started, or failed, is never started again.
 */
export async function sweepMissedReviews(deps: SyncDeps): Promise<void> {
  if (!deps.review) return;
  for (const writer of await deps.internal.unreviewed()) {
    if (writer.adapter !== deps.adapter.id || writer.review || !writer.done) continue;
    await startReview(deps, writer, writer.done);
  }
}
