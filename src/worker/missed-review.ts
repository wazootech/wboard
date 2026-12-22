import { reviewKey } from "@/backend/review-policy/pull.ts";
import { roundAfter } from "@/backend/review-policy/rounds.ts";
import type { RunRecord } from "@/core/run.ts";
import { noShowOf, restartKeyOf } from "@/worker/review-restart.ts";
import type { RunStore } from "@/worker/runs.ts";

/**
 * missedReview says whether a writer that reported a pull request done still has no review of it (#150), or a review its
 * host never took that has not been restarted (#374).
 */
export function missedReview(store: RunStore, record: RunRecord): boolean {
  const { done } = record;
  if (done === undefined) return false;
  const sessions = store.forTask(record.task, record.id);
  // A key another repository's review of this name holds is not this one's (#250).
  const taken = (key: string) => {
    const holder = store.byIntent(key);
    return !!holder && sessions.some((session) => session.id === holder.id && !session.guessed);
  };
  // A reviewer its host never took comes back once, until its restart is reserved (#374).
  const lost = noShowOf(record, done, sessions);
  if (lost) return !taken(restartKeyOf(lost));
  const round = roundAfter(record, done, sessions);
  return (
    round !== undefined &&
    !sessions.some((session) => session.review?.writer === record.id) &&
    !taken(reviewKey(record.task, done, round))
  );
}
