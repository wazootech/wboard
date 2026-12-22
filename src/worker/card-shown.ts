import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { Placed } from "@/worker/placed.ts";
import type { RunRecord } from "@/core/run.ts";
import { type CardRecord, verdictPull } from "@/core/verdict/card-record.ts";
import { cursorOf } from "@/worker/cursor.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { recordedAfterMerge } from "@/worker/override-checks.ts";

/** RecordFor reads the latest verdict record of a task's pull request (`owner/repo#n`), as the card shows it. */
export type RecordFor = (task: string, pullRequest: string, runExists: boolean) => CardRecord | undefined;

type RunOf = (runId: string) => RunRecord | undefined;

/** withRecord joins a review with its pull request's latest verdict record (#323). */
function withRecord(task: string, review: CardReview, runOf: RunOf, recordFor: RecordFor): CardReview {
  // Only the record of the run the card was built from shows: another round's result is not this card's.
  const id = review.runId;
  const run = id === undefined ? undefined : runOf(id);
  // The record is under the name the run started with, which a renamed repository's card no longer has.
  const own = run?.task ?? task;
  const pull = verdictPull(own, review.pullRequest);
  const record = pull === undefined || id === undefined ? undefined : recordFor(own, pull, run !== undefined);
  const { stale } = review;
  return record?.reviewerRunId === id ? { ...review, record: { ...record!, ...(stale && { stale }) } } : review;
}

/** shownReviews adds each review's record, and drops whom to offer an override off the board once it is recorded. */
export function shownReviews(
  { data, moved }: Placed<CardReview>,
  runOf: RunOf,
  log?: EventLog,
  recordFor?: RecordFor,
): Placed<CardReview> {
  const recorded = log && recordedAfterMerge(log);
  // A review that moved is often the one a card shows, so each run's record is read once.
  const joins = new Map<string | undefined, CardReview>();
  const join = (task: string, review: CardReview) => {
    const id = JSON.stringify(review);
    if (!joins.has(id)) joins.set(id, recordFor ? withRecord(task, review, runOf, recordFor) : review);
    return joins.get(id)!;
  };
  const shown = (task: string, review: CardReview) => {
    const joined = join(task, review);
    if (!joined.override || !recorded?.has(joined.override)) return joined;
    const { overrideFor: _done, ...rest } = joined;
    return rest;
  };
  return {
    data: Object.fromEntries(Object.entries(data).map(([task, review]) => [task, shown(task, review)])),
    moved: moved.map((entry) => ({ ...entry, value: shown(entry.task, entry.value) })),
  };
}

/** projected is the body of a card read: what each card shows, what moved, and what it was read from. */
export function projected<T>({ data, moved }: Placed<T>, log?: EventLog): Projected<Record<string, T>> & Placed<T> {
  const inputs: Inputs = { registry: { evaluatedAt: Date.now(), tasks: Object.keys(data).length } };
  return { cursor: cursorOf(log), inputs, data, moved };
}
