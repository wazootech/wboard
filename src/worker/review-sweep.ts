import { startReview } from "@/backend/review-policy/reviewer.ts";
import { stopSession } from "@/backend/review-policy/stop.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { noShowOf } from "@/worker/review-restart.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/**
 * Keeping reviews moving (#150): a reviewer or a fixer (#158) that runs too long is stopped and failed, so it never
 * blocks its task, and a writer whose review a sync missed gets one later.
 */

/** REVIEWER_MAX_MS is how long a reviewer may stay live before sync stops it and fails it. */
export const REVIEWER_MAX_MS = 30 * 60_000;

/** REVIEWER_HARD_MS is when sync fails a reviewer it still cannot stop, so a stuck stop cannot hold the task forever. */
export const REVIEWER_HARD_MS = 60 * 60_000;

/** FIXER_MAX_MS is how long a fixer may stay live before sync stops it and fails it (#158). */
export const FIXER_MAX_MS = 2 * 60 * 60_000;

/** FIXER_HARD_MS is when sync fails a fixer it still cannot stop. */
export const FIXER_HARD_MS = 3 * 60 * 60_000;

/** Limits are how long one kind of session may run, and its name in a reason. */
interface Limits {
  max: number;
  hard: number;
  name: string;
}

/** limitsFor gives a reviewer's or a fixer's limits, and none for any other session. */
function limitsFor(record: RunRecord): Limits | undefined {
  if (record.review) return { max: REVIEWER_MAX_MS, hard: REVIEWER_HARD_MS, name: "review" };
  if (record.fixes) return { max: FIXER_MAX_MS, hard: FIXER_HARD_MS, name: "fix" };
  return undefined;
}

/** isNotFound is true for an error the backend answered with 404: the session is gone. */
export const isNotFound = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;

/** expiry says why a session past its limit ends now, or undefined to keep it live and retry the stop. */
function expiry(limits: Limits, age: number, stopped: boolean, lost: boolean): string | undefined {
  const { max, hard, name } = limits;
  if (stopped) return `the ${name} ran past ${max / 60_000} minutes`;
  if (lost) return `the ${name} ran too long, and its session was lost`;
  if (age > hard) return `the ${name} ran past ${hard / 60_000} minutes, and stopping it failed`;
  return undefined;
}

/**
 * expireReviewer stops a live reviewer older than REVIEWER_MAX_MS, or a fixer older than FIXER_MAX_MS, such as one
 * that never runs a turn, then fails it
 * and closes its spend. When the stop fails, the record stays live and the next sync tries again, unless the session
 * is lost (404) or the reviewer is past REVIEWER_HARD_MS; then it fails anyway, and its budget caps what it can spend.
 * Its final spend uses the usage read now, not the last sync's, when the backend still reports it.
 */
export async function expireReviewer(deps: SyncDeps, record: RunRecord, lost = false): Promise<void> {
  const age = deps.now() - record.startedAt;
  const limits = limitsFor(record);
  if (!limits || age <= limits.max) return;
  const failure = await stopSession(deps.adapter, record.nativeId);
  const reason = expiry(limits, age, !failure, lost || (failure !== undefined && isNotFound(failure.error)));
  if (!reason) return void console.warn("wboard expire:", record.id, `could not stop the ${limits.name}; retrying`);
  const usage = (await deps.adapter.usage?.(record.nativeId).catch(() => undefined)) ?? record.usage;
  await deps.internal.update(record.id, {
    move: { state: "failed", endedBy: "adapter", reason, cause: "timeout" },
    usage,
  });
  await deps.internal.recordSpend(spendFrom(record, usage, deps.now()));
}

/**
 * away says whether a lost review's host is not back. A check that throws is logged and reads as away, so the other
 * reviews are still swept, and this one is checked again on the next tick (#388).
 */
async function away(deps: SyncDeps, lost: RunRecord, writer: RunRecord): Promise<boolean> {
  try {
    const since = lost.endedAt ?? lost.startedAt;
    return (await deps.adapter.reachable?.(lost.meta ?? writer.meta, since)) === false;
  } catch (error) {
    console.warn("wboard review:", writer.task, "could not check for its host:", String(error));
    return true;
  }
}

/**
 * sweepMissedReviews starts the review for each recent writer, or fixer, that completed with a done link but has none for the pull request's
 * next round, as when a sync ended between the writer's end and its reviewer's start. startReview reserves by pull
 * request and round, so a review already started, or failed, is never started again.
 */
export async function sweepMissedReviews(deps: SyncDeps): Promise<void> {
  if (!deps.review) return;
  for (const writer of await deps.internal.unreviewed(deps.adapter.id)) {
    if (writer.adapter !== deps.adapter.id || writer.review || !writer.done) continue;
    const lost = noShowOf(writer, writer.done, await deps.internal.forTask(writer.task, writer.id));
    // A review its host never took waits for that host to be back; a restart is its own run (#374).
    if (lost && (await away(deps, lost, writer))) continue;
    await startReview(deps, writer, writer.done, lost);
  }
}
